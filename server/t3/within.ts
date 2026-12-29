// What was said and done inside one T3 thread: messages, commands, their results and its helpers' work. T3's own search
// only covers messages, so an answer that turned up in a tool's output can't be found with it.
import { isHis, OWNER } from "../owner.ts";
import { safe } from "../mac/chat.ts";

type Call = (tool: string, args: Record<string, unknown>) => Promise<any>;
type At = { threadId: string; environmentId?: string };
type Item = { position: number; type: string; title?: string; text?: string; updatedAt: string; status?: string; commandDescription?: string; subagentId?: string };
type Found = { from: string; at: string; text: string };

const STEP = 8, AT_ONCE = 5, MOST = 640, HELPERS = 10; // T3 fits about this many long items in one answer. It does them one after another, so asking for more at once only makes each slower.
const filler = new Set("a an the and or to for of on in at is was are were with by i my me we us our you your it its this that these those what which why how when where who did do does done have had has can could would should there about thread t3 conversation find search tell explain".split(" "));
const words = (s: string) => s.toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];
/** "tests" finds "test", and "deploy" finds "deployed". */
const stem = (w: string) => w.length > 4 ? w.replace(/(?:ing|ed|es|s)$/, "") : w;
const terms = (q: string) => [...new Set(words(q).filter(w => !filler.has(w)).map(stem))].slice(0, 14);
const who = (i: Item) => i.type === "user_message" ? OWNER : i.type === "assistant_message" ? "Agent" : i.type === "reasoning" ? "Agent's thinking" : `Agent's ${i.commandDescription ?? i.title ?? i.type.replaceAll("_", " ")}`;

/** The newest items, oldest first, as many as it can get by `end`: he's waiting, and T3 can be busy. Pages overlap when items are short, so each position counts once. */
async function items(call: Call, at: At, most: number, long: number, end: number, signal: AbortSignal) {
	const read = (more: object) => call("t3_thread_read", { ...at, view: "activity", limit: STEP, runLimit: 1, maxCharsPerItem: long, ...more });
	const first = await read({}); signal.throwIfAborted();
	const all = new Map<number, Item>(), take = (p: any) => { for (const i of p.items) all.set(i.position, i); };
	take(first);
	const todo: number[] = []; for (let p = first.earlierPosition ?? 0; p > 0 && todo.length * STEP < most; p -= STEP) todo.push(p);
	await Promise.all(Array.from({ length: AT_ONCE }, async () => {
		const over = () => signal.aborted || performance.now() > end;
		for (let p; !over() && (p = todo.shift()) !== undefined;) {
			// A page of very long items comes back short, so ask again for the rest of it.
			for (let before = p, n = 0; before > p - STEP && before > 0 && n < STEP && !over(); n++) {
				const page = await read({ beforePosition: before }).catch(() => undefined); if (!page?.items.length) break;
				take(page); before = page.items[0].position;
			}
		}
	}));
	signal.throwIfAborted();
	return { thread: first.thread, cut: todo.length > 0, items: [...all.values()].filter(i => i.text?.trim()).sort((a, b) => a.position - b.position) };
}

/** The stretch of a long result with the most of what he asked about. */
function around(s: string, q: Map<string, number>, size: number) {
	if (s.length <= size) return s;
	const hits = [...s.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)].map(m => ({ at: m.index, w: stem(m[0]) })).filter(h => q.has(h.w)).slice(0, 4000);
	let start = 0, best = -1;
	for (let i = 0; i < hits.length; i++) {
		const from = Math.max(0, hits[i].at - size / 4), seen = new Set<string>(); let score = 0;
		for (let j = i; j < hits.length && hits[j].at < from + size; j++) if (!seen.has(hits[j].w)) { seen.add(hits[j].w); score += q.get(hits[j].w)!; }
		if (score > best) { best = score; start = from; }
	}
	return (start ? "…" : "") + s.slice(start, start + size) + (start + size < s.length ? "…" : "");
}
const tidy = (s: string) => safe(s).replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n").trim();

/** Its helpers are read side by side, and share the few places in T3's line. */
function inLine(call: Call): Call {
	let going = 0; const waiting: (() => void)[] = [];
	return async (tool, args) => {
		if (going >= AT_ONCE) await new Promise<void>(r => waiting.push(r)); else going++;
		try { return await call(tool, args); } finally { const next = waiting.shift(); if (next) next(); else going--; }
	};
}
/** Without a query: what it was asked, and where it got to. */
export async function within(call: Call, at: At, query: string, signal: AbortSignal, ms = 2800) {
	call = inLine(call); const began = performance.now();
	const main = await items(call, at, MOST, 8000, began + .65 * ms, signal), by = main.thread.startedBy?.personId, q = terms(query);
	// A delegated helper's thread has the id of its step here. Another's is asked for by title, as T3 lists only some 25 threads at a time, whatever the limit.
	const steps = [...new Map(main.items.filter(i => i.type === "subagent").reverse().map(i => [i.subagentId ?? i.title, i])).values()].slice(0, HELPERS);
	const ids = await Promise.all(steps.map(async i => i.subagentId?.startsWith("node:delegated-task:") ? [i.subagentId.replace("node", "thread")] : !i.title ? [] :
		call("t3_thread_list", { ...at.environmentId && { environmentId: at.environmentId }, allProjects: true, includeSubagents: true, titleContains: i.title, limit: 20 }).then(r => (r.threads as any[]).filter(t => t.parentThreadId === at.threadId).map(t => t.threadId as string), () => [])));
	const kids = (await Promise.all([...new Set(ids.flat())].slice(0, HELPERS).map(threadId => items(call, { ...at, threadId }, q.length ? STEP * 5 : 0, 5000, began + ms, signal).catch(() => undefined))))
		.filter(k => k && k.thread.parentThreadId === at.threadId && k.thread.relationshipToParent !== "fork" && (isHis(k.thread) || k.thread.startedBy?.personId === by)).map(k => k!); signal.throwIfAborted();
	const about = { title: main.thread.title, ...main.cut && { note: "There wasn't time to read its oldest part." }, status: main.thread.status, ...main.thread.parentThreadId && { parent: main.thread.parentThreadId }, ...kids.length && { helpers: kids.map(k => ({ title: k.thread.title, status: k.thread.status })) } };
	const line = (i: Item, size: number, name?: string): Found => ({ from: (name ? `helper “${name}”, ` : "") + who(i), at: i.updatedAt, text: around(tidy(i.text!), new Map(), size) });
	if (!q.length) {
		const his = main.items.filter(i => i.type === "user_message"), said = main.items.filter(i => i.type === "assistant_message");
		return { ...about, found: [...new Set([...his.slice(0, 1), ...his.slice(-3), ...said.slice(-4)])].sort((a, b) => a.position - b.position).map(i => line(i, 900)) };
	}
	const all: { i: Item; name?: string }[] = [...main.items.map(i => ({ i })), ...kids.flatMap(k => k.items.map(i => ({ i, name: k.thread.title as string })))];
	const sets = all.map(({ i }) => new Set(words(`${i.title ?? ""} ${i.commandDescription ?? ""} ${i.text}`).map(stem)));
	// A word that's everywhere in this thread says little about where the answer is.
	const weight = new Map(q.map(w => [w, Math.log(1 + all.length / (1 + sets.filter(s => s.has(w)).length))]));
	const total = [...weight.values()].reduce((a, b) => a + b, 0) || 1;
	const scored = all.map((x, n) => ({ ...x, score: q.reduce((t, w) => t + (sets[n].has(w) ? weight.get(w)! : 0), 0) / total + (/message$/.test(x.i.type) ? .12 : 0) + .05 * n / all.length })).filter(x => x.score > .3);
	const top = scored.sort((a, b) => b.score - a.score).slice(0, 6).sort((a, b) => a.i.updatedAt < b.i.updatedAt ? -1 : 1);
	return { ...about, found: top.map(({ i, name }) => ({ ...line(i, 0, name), text: around(tidy(i.text!), weight, 900) })) };
}
