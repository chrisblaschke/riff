// What was said and done inside one T3 thread: messages, commands, their results and its helpers' work. T3's own search
// only covers messages, so an answer that turned up in a tool's output can't be found with it.
import { OWNER } from "../owner.ts";
import { safe } from "../mac/chat.ts";

type Call = (tool: string, args: Record<string, unknown>) => Promise<any>;
type At = { threadId: string; environmentId?: string };
type Item = { position: number; type: string; title?: string; text?: string; updatedAt: string; status?: string; commandDescription?: string };
type Found = { from: string; at: string; text: string };

const STEP = 8, AT_ONCE = 16, MOST = 640, HELPERS = 6; // T3 fits about this many long items in one answer, in some 20 ms
const filler = new Set("a an the and or to for of on in at is was are were with by i my me we us our you your it its this that these those what which why how when where who did do does done have had has can could would should there about thread t3 conversation find search tell explain".split(" "));
const words = (s: string) => s.toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];
/** "tests" finds "test", and "deploy" finds "deployed". */
const stem = (w: string) => w.length > 4 ? w.replace(/(?:ing|ed|es|s)$/, "") : w;
const terms = (q: string) => [...new Set(words(q).filter(w => !filler.has(w)).map(stem))].slice(0, 14);
const who = (i: Item) => i.type === "user_message" ? OWNER : i.type === "assistant_message" ? "Agent" : i.type === "reasoning" ? "Agent's thinking" : `Agent's ${i.commandDescription ?? i.title ?? i.type.replaceAll("_", " ")}`;

/** The newest items, oldest first. Pages overlap when items are short, so each position counts once. */
async function items(call: Call, at: At, most: number) {
	const read = (more: object) => call("t3_thread_read", { ...at, view: "activity", limit: STEP, runLimit: 1, maxCharsPerItem: 20_000, ...more });
	const first = await read({}), all = new Map<number, Item>(), take = (p: any) => { for (const i of p.items) all.set(i.position, i); };
	take(first);
	const todo: number[] = []; for (let p = first.earlierPosition ?? 0; p > 0 && todo.length * STEP < most; p -= STEP) todo.push(p);
	await Promise.all(Array.from({ length: AT_ONCE }, async () => {
		for (let p; (p = todo.shift()) !== undefined;) {
			// A page of very long items comes back short, so ask again for the rest of it.
			for (let before = p, n = 0; before > p - STEP && before > 0 && n < STEP; n++) {
				const page = await read({ beforePosition: before }).catch(() => undefined); if (!page?.items.length) break;
				take(page); before = page.items[0].position;
			}
		}
	}));
	return { thread: first.thread, items: [...all.values()].filter(i => i.text?.trim()).sort((a, b) => a.position - b.position) };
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

/** Without a query: what it was asked, and where it got to. */
export async function within(call: Call, at: At, query: string, signal: AbortSignal) {
	const under = call("t3_thread_list", { ...at.environmentId && { environmentId: at.environmentId }, allProjects: true, includeSubagents: true, limit: 200 })
		.then(r => (r.threads as any[]).filter(t => t.parentThreadId === at.threadId), () => []);
	const main = await items(call, at, MOST); signal.throwIfAborted();
	const kids = (await under).slice(0, HELPERS), q = terms(query);
	const about = { title: main.thread.title, status: main.thread.status, ...main.thread.parentThreadId && { parent: main.thread.parentThreadId }, ...kids.length && { helpers: kids.map(k => ({ title: k.title, status: k.status })) } };
	const line = (i: Item, size: number, name?: string): Found => ({ from: (name ? `helper “${name}”, ` : "") + who(i), at: i.updatedAt, text: around(tidy(i.text!), new Map(), size) });
	if (!q.length) {
		const his = main.items.filter(i => i.type === "user_message"), said = main.items.filter(i => i.type === "assistant_message");
		return { ...about, found: [...new Set([...his.slice(0, 1), ...his.slice(-3), ...said.slice(-4)])].sort((a, b) => a.position - b.position).map(i => line(i, 900)) };
	}
	const helped = await Promise.all(kids.map(k => items(call, { ...at, threadId: k.threadId }, STEP * 10).then(r => r.items.map(i => ({ i, name: k.title as string })), () => [])));
	signal.throwIfAborted();
	const all: { i: Item; name?: string }[] = [...main.items.map(i => ({ i })), ...helped.flat()];
	const sets = all.map(({ i }) => new Set(words(`${i.title ?? ""} ${i.commandDescription ?? ""} ${i.text}`).map(stem)));
	// A word that's everywhere in this thread says little about where the answer is.
	const weight = new Map(q.map(w => [w, Math.log(1 + all.length / (1 + sets.filter(s => s.has(w)).length))]));
	const total = [...weight.values()].reduce((a, b) => a + b, 0) || 1;
	const scored = all.map((x, n) => ({ ...x, score: q.reduce((t, w) => t + (sets[n].has(w) ? weight.get(w)! : 0), 0) / total + (/message$/.test(x.i.type) ? .12 : 0) + .05 * n / all.length })).filter(x => x.score > .3);
	const top = scored.sort((a, b) => b.score - a.score).slice(0, 6).sort((a, b) => a.i.updatedAt < b.i.updatedAt ? -1 : 1);
	return { ...about, found: top.map(({ i, name }) => ({ ...line(i, 0, name), text: around(tidy(i.text!), weight, 900) })) };
}
