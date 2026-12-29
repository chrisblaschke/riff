// What was said and done inside one T3 thread: messages, commands, their results and its helpers' work. T3's own search
// only covers messages, so an answer that turned up in a tool's output can't be found with it.
import { isHis, OWNER } from "../owner.ts";
import { unless } from "./mcp.ts";
import { safe } from "../mac/chat.ts";

type Call = (tool: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;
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

/** What was read of a thread stays in memory, never on disk, as positions don't move: the next question only needs what's new. */
type Kept = { thread?: any; items: Map<number, Item>; top: number; most: number; at: number; kids: string[]; /** `users` are the questions waiting for it. It stops when the last one gives up, unless it was started ahead of any. */ reading?: { done: Promise<void>; stop: AbortController; users: number; ahead: boolean } };
const kept = new Map<string, Kept>(), THREADS = 40;
function keep(at: At): Kept {
	const id = `${at.environmentId ?? ""}/${at.threadId}`, k = kept.get(id) ?? { items: new Map(), top: 0, most: 0, at: 0, kids: [] };
	kept.delete(id); kept.set(id, k); for (const old of kept.keys()) { if (kept.size <= THREADS) break; kept.get(old)!.reading?.stop.abort(); kept.delete(old); }
	return k;
}
const live = (s?: string) => !/^(?:completed|failed|cancelled|interrupted)$/.test(s ?? "");
/** The opening, and the newest items. Pages overlap when items are short, so each position counts once. */
async function load(call: Call, at: At, most: number, long: number, signal: AbortSignal) {
	const k = keep(at); k.at = 0; const read = (more: object) => call("t3_thread_read", { ...at, view: "activity", limit: STEP, runLimit: 1, maxCharsPerItem: long, ...more }, signal);
	const take = (p: any) => { for (const i of p?.items ?? []) { k.items.set(i.position, i); stale.delete(i.position); } };
	// The last few, and any still going when they were read, may say more by now.
	// They stay until then: old words are better than none if T3 is slow.
	const stale = new Set<number>(); for (const [p, i] of k.items) if (p > k.top - 4 || i.status && live(i.status)) stale.add(p);
	const have = (p: number) => k.items.has(p) && !stale.has(p);
	const opening = have(0) && ![1, 2, 3].some(p => stale.has(p)) ? undefined : read({ afterPosition: -1, limit: 4 }).then(take, () => {});
	const first = await read({}); take(first); k.thread = first.thread; k.top = Math.max(first.earlierPosition ?? 0, ...first.items.map((i: Item) => i.position)); k.most = most;
	for (const p of k.items.keys()) if (p > k.top || p > 3 && p < k.top - most - 8) k.items.delete(p); // rolled back since, or too old by now
	const todo: number[] = []; for (let p = first.earlierPosition ?? 0; p > 0 && todo.length * STEP < most; p -= STEP) todo.push(p);
	await Promise.all([opening, ...Array.from({ length: AT_ONCE }, async () => {
		for (let p; !signal.aborted && (p = todo.shift()) !== undefined;) {
			// A page of very long items comes back short, so ask again for the rest of it.
			for (let before = p, n = 0; before > p - STEP && before > 0 && n < STEP && !signal.aborted; n++) {
				if (have(before - 1)) { before--; n--; continue; }
				const page = await read({ beforePosition: before }).catch(() => undefined); if (!page?.items.length) break;
				take(page); before = page.items[0].position;
			}
		}
	})]);
	signal.throwIfAborted(); k.at = performance.now();
}
const inOrder = (k: Kept) => [...k.items.values()].filter(i => i.text?.trim()).sort((a, b) => a.position - b.position);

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
function inLine(call: Call, signal: AbortSignal): Call {
	let going = 0; const waiting: (() => void)[] = [];
	return async (tool, args) => {
		signal.throwIfAborted(); if (going >= AT_ONCE) await new Promise<void>(r => waiting.push(r)); else going++;
		try { signal.throwIfAborted(); return await call(tool, args, signal); } finally { const next = waiting.shift(); if (next) next(); else going--; }
	};
}
/** Reads a thread and its helpers, or what's new in them. Undefined when that was only just done. */
function reading(from: Call, at: At) {
	const k = keep(at); if (k.reading && !k.reading.stop.signal.aborted) return k.reading; if (k.at && performance.now() - k.at < 1500) return;
	const stop = new AbortController(), late = setTimeout(() => stop.abort(), 20_000), { signal } = stop, call = inLine(from, signal);
	const r = k.reading = { stop, users: 0, ahead: false, done: (async () => {
		await load(call, at, MOST, 8000, signal); k.at = 0; // not done until its helpers are
		// A delegated helper's thread has the id of its step here. Another's is asked for by title, as T3 lists only some 25 threads at a time, whatever the limit.
		const steps = [...new Map(inOrder(k).filter(i => i.type === "subagent").reverse().map(i => [i.subagentId ?? i.title, i])).values()].slice(0, HELPERS);
		const ids = await Promise.all(steps.map(async i => i.subagentId?.startsWith("node:delegated-task:") ? [i.subagentId.replace("node", "thread")] : !i.title ? [] :
			call("t3_thread_list", { ...at.environmentId && { environmentId: at.environmentId }, allProjects: true, includeSubagents: true, titleContains: i.title, limit: 20 }).then(r => (r.threads as any[]).filter(t => t.parentThreadId === at.threadId).map(t => t.threadId as string), () => [])));
		k.kids = [...new Set(ids.flat())].slice(0, HELPERS);
		await Promise.all(k.kids.map(threadId => { const kid = keep({ ...at, threadId }); if (!kid.at || live(kid.thread?.status) || performance.now() - kid.at > 60_000) return load(call, { ...at, threadId }, STEP * 5, 5000, signal).catch(() => {}); }));
		if (!signal.aborted) k.at = performance.now();
	})().finally(() => { clearTimeout(late); if (k.reading === r) k.reading = undefined; }) };
	r.done.catch(() => {}); return r;
}
/** Started while he's still talking, so it's there by the time it's asked for. It isn't stopped with that request, as whatever he asks next has use for it. */
let ahead: ReturnType<typeof reading>;
export function readAhead(call: Call, at: At) {
	const r = reading(call, at); if (!r || r === ahead) return;
	if (ahead) { ahead.ahead = false; if (!ahead.users) ahead.stop.abort(); } // he has moved on to another thread
	ahead = r; r.ahead = true;
}
/** Without a query: what it was asked, and where it got to. */
export async function within(call: Call, at: At, query: string, signal: AbortSignal, ms = 2800) {
	const k = keep(at), r = reading(call, at);
	// He's waiting, and T3 can be busy: after a while it's whatever has come in.
	if (r) { r.users++; const end = AbortSignal.any([signal, AbortSignal.timeout(ms)]); try { await unless(r.done, end); } catch (e) { if (!end.aborted && !k.thread) throw e; } finally { if (!--r.users && !r.ahead) r.stop.abort(); } }
	signal.throwIfAborted(); if (!k.thread) throw new Error("T3 is slow to answer. Try again.");
	const main = { thread: k.thread, items: inOrder(k), cut: Array.from({ length: Math.min(k.top, k.most) }, (_, n) => k.top - n).some(p => !k.items.has(p)) || k.top > k.most + 4 }, by = main.thread.startedBy?.personId, q = terms(query);
	const kids = k.kids.map(threadId => keep({ ...at, threadId })).filter(k => k.thread?.parentThreadId === at.threadId && k.thread.relationshipToParent !== "fork" && (isHis(k.thread) || k.thread.startedBy?.personId === by)).map(k => ({ thread: k.thread, items: inOrder(k) }));
	const about = { title: main.thread.title, ...main.cut && { note: "Some of its middle wasn't read." }, status: main.thread.status, ...main.thread.parentThreadId && { parent: main.thread.parentThreadId }, ...kids.length && { helpers: kids.map(k => ({ title: k.thread.title, status: k.thread.status })) } };
	const line = (i: Item, size: number, name?: string): Found => ({ from: (name ? `helper “${name}”, ` : "") + who(i), at: i.updatedAt, text: around(tidy(i.text!), new Map(), size) });
	const messages = main.items.filter(i => /message$/.test(i.type)), opening = messages.filter(i => i.position < 40).slice(0, 3).map((i, n) => line(i, n ? 400 : 1200));
	if (!q.length) {
		const his = main.items.filter(i => i.type === "user_message"), said = main.items.filter(i => i.type === "assistant_message");
		return { ...about, opening, found: [...new Set([...his.slice(-3), ...said.slice(-4)])].sort((a, b) => a.position - b.position).map(i => line(i, 900)) };
	}
	const all: { i: Item; name?: string }[] = [...main.items.map(i => ({ i })), ...kids.flatMap(k => k.items.map(i => ({ i, name: k.thread.title as string })))];
	const sets = all.map(({ i }) => new Set(words(`${i.title ?? ""} ${i.commandDescription ?? ""} ${i.text}`).map(stem)));
	// A word that's everywhere in this thread says little about where the answer is.
	const weight = new Map(q.map(w => [w, Math.log(1 + all.length / (1 + sets.filter(s => s.has(w)).length))]));
	const total = [...weight.values()].reduce((a, b) => a + b, 0) || 1;
	const scored = all.map((x, n) => ({ ...x, score: q.reduce((t, w) => t + (sets[n].has(w) ? weight.get(w)! : 0), 0) / total + (/message$/.test(x.i.type) ? .12 : 0) + .05 * n / all.length })).filter(x => x.score > .3);
	const top = scored.sort((a, b) => b.score - a.score).slice(0, 6).sort((a, b) => a.i.updatedAt < b.i.updatedAt ? -1 : 1);
	return { ...about, opening, found: top.map(({ i, name }) => ({ ...line(i, 0, name), text: around(tidy(i.text!), weight, 900) })) };
}
