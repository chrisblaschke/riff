// On demand only. T3 indexes the messages already. Its search favours titles, so read the
// likely conversations and require evidence in what was said, not the title or first prompt.
import { isHis, OWNER, SAID } from "../owner.ts";
import type { Thread } from "./threads.ts";

type Call = (tool: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;
type Hit = { host: string; environmentId?: string; threadId: string; projectId: string; title: string; link: string; source: string; snippet?: string; messageCreatedAt?: string };
type Line = { type: string; runId: string; position: number; text: string; updatedAt: string; textTruncated?: boolean };
type Evidence = { thread: Thread; score: number; covered: boolean; excerpts: string[]; date: string };
const filler = new Set("a an the and or to for of on in at is was are were with by i my me we us our you your it its this that one about from where when which what why how did do does have had has can could would should thread threads t3 conversation chat talked talking discussed discussing asked asking said earlier previously decided decide remember mentioned comparing compared worked out".split(" "));
const tokens = (s: string) => s.toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];
const terms = (s: string) => [...new Set(tokens(s).filter(t => !filler.has(t)))].slice(0, 10);
const count = (q: string[], s: string) => { const words = new Set(tokens(s)); return q.filter(t => words.has(t)).length; };
// Don't rediscover the request to find this conversation, or the transcript of a previous search.
const lookup = /\b(?:open|find|look up|search|pull up|show me|take me to)\b.{0,55}\b(?:thread|conversation|chat)\b|\bt3_thread_(?:search|read)\b/i;
const ASKED = new RegExp(`^[\\s\\S]*?(?<!\\S)${SAID.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*`);
const clean = (s: string) => s.split("\n\nSCREEN DATA")[0].replace(ASKED, "").replace(/\s+/g, " ").trim();
function excerpt(s: string, q: string[]) {
	if (s.length <= 440) return s;
	const words = [...s.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)].filter(m => q.includes(m[0]));
	let start = 0, best = 0;
	for (const m of words) {
		const at = Math.max(0, Math.min(s.length - 440, m.index - 90)), n = count(q, s.slice(at, at + 440));
		if (n > best) { start = at; best = n; }
	}
	return (start ? "…" : "") + s.slice(start, start + 440) + (start + 440 < s.length ? "…" : "");
}

async function check(call: Call, hit: Hit, q: string[]): Promise<Evidence | undefined> {
	const { threadId, environmentId, host, projectId } = hit;
	const read = (args = {}) => call("t3_thread_read", { ...environmentId && { environmentId }, threadId, limit: 80, runLimit: 1, maxCharsPerItem: 2400, ...args });
	let page = await read();
	const t = page.thread;
	if (t.archived || t.parentThreadId || !isHis(t)) return;
	// Search gives a time, not a position. Seek an older match rather than reading a long thread end to end.
	const when = hit.messageCreatedAt;
	if (!when && page.earlierPosition > 0) {
		const first = await read({ afterPosition: -1 });
		page.items.unshift(...first.items.filter((l: Line) => l.position < page.earlierPosition));
	} else if (when && page.items[0]?.updatedAt > when && page.earlierPosition > 0) {
		let low = 0, high = page.earlierPosition, later = page.items;
		for (let n = 0; n < 6 && low < high; n++) {
			const at = high - low <= 100 || n === 0 && Date.parse(when) - Date.parse(t.createdAt) < 300_000 ? low : (low + high) >> 1;
			if (!n && Date.parse(later[0].updatedAt) - Date.parse(when) < 600_000) {
				page = await read({ beforePosition: high });
				if (page.items[0]?.updatedAt <= when) break;
				high = page.earlierPosition; later = page.items;
				continue;
			}
			page = await read({ afterPosition: at - 1 });
			if (!page.items.length || page.items[0].updatedAt > when) { high = at; if (page.items.length) later = page.items; }
			else if (page.items.at(-1).updatedAt < when) low = page.items.at(-1).position + 1;
			else break;
		}
		// The question and answer can straddle a page boundary.
		const last = page.items.at(-1)?.position;
		if (last !== undefined) page.items.push(...later.filter((l: Line) => l.position > last).slice(0, 4));
	}
	const lines = (page.items as Line[]).filter(l => /^(user|assistant)_message$/.test(l.type) && l.text).map(l => ({ ...l, text: clean(l.text) }));
	const thread: Thread = { threadId, environmentId, host, projectId, project: "", root: "", title: t.title, link: t.link ?? hit.link, settled: t.settled };
	let best: Evidence | undefined;
	for (const [i, line] of lines.entries()) {
		if (lookup.test(line.text)) continue;
		const own = count(q, line.text); if (!own) continue;
		const user = line.type === "user_message";
		const nearby = lines.slice(Math.max(0, i - 2), i + 5).filter(l => l.type !== line.type && !lookup.test(l.text) && (l.runId === line.runId || Math.abs(Date.parse(l.updatedAt) - Date.parse(line.updatedAt)) < 300_000));
		const other = nearby.toReversed().sort((a, b) => count(q, b.text) - count(q, a.text))[0];
		const together = count(q, line.text + " " + (other?.text ?? ""));
		if (together < Math.ceil(.55 * q.length)) continue;
		const score = (.65 * own + .35 * together + .12 * count(q, other?.text ?? "")) / q.length + (user ? .08 : 0);
		if (best && best.score >= score) continue;
		// A progress note may repeat the question while the decision itself comes later in the same turn.
		const last = user && lines.findLast(l => l.runId === line.runId && l.type === "assistant_message" && l.position > line.position && !lookup.test(l.text));
		const answer = last && own === q.length ? last : other;
		const excerpts = [line, ...answer ? [answer] : []].sort((a, b) => a.position - b.position)
			.map(l => (l.type === "user_message" ? `${OWNER}: ` : "Agent: ") + excerpt(l.text, q));
		best = { thread, score, covered: together === q.length, excerpts, date: line.updatedAt.slice(0, 10) };
	}
	return best;
}

export async function findHistory(call: Call, query: string, peers: string[]) {
	const q = terms(query);
	if (!q.length) throw new Error("Give the subject of the discussion.");
	const search = async (host = "", environmentId?: string, words = q) => {
		const { matches } = await call("t3_thread_search", { ...environmentId && { environmentId }, allProjects: true, query: words.join(" "), limit: 40 });
		return (matches as Hit[]).map(h => ({ ...h, host, environmentId }));
	};
	const [local, links] = await Promise.all([search(), call("t3_environment_links", {}).then(r => r.links as { label: string; status: string; environmentId: string }[], () => [])]);
	const hosts = links.filter(l => l.status === "reachable" && peers.includes(l.label));
	const pages = await Promise.all([local, ...hosts.map(h => search(h.label, h.environmentId).catch(() => []))]);
	// T3 normally requires every word in one message. Two anchors can locate a discussion spanning several.
	if (q.length >= 3 && !pages.flat().some(h => h.source !== "title" && !lookup.test(h.snippet ?? ""))) {
		const pair = q.toSorted((a, b) => b.length - a.length).slice(0, 2);
		pages.push(...await Promise.all([search("", undefined, pair), ...hosts.map(h => search(h.label, h.environmentId, pair).catch(() => []))]));
	}
	const rank = (h: Hit) => (h.source === "user" ? 2 : h.source === "title" ? 0 : 1) + count(q, h.snippet ?? h.title) / q.length;
	const hits = pages.flat().filter(h => !lookup.test(h.snippet ?? "")).sort((a, b) => rank(b) - rank(a))
		.filter((h, i, a) => a.findIndex(x => x.threadId === h.threadId && x.host === h.host) === i).slice(0, 8);
	const checked = await Promise.allSettled(hits.map(h => check(call, h, q)));
	const matches = checked.flatMap(r => r.status === "fulfilled" && r.value ? [r.value] : []).sort((a, b) => +!!a.thread.settled - +!!b.thread.settled || b.score - a.score);
	// One he's done with is opened only when nothing he's still on fits.
	const [x, y] = matches;
	return { clear: !!x?.covered && x.score >= .95 && (!y || x.score - y.score > .1) && !(!x.thread.settled && matches.some(m => m.thread.settled && m.covered && m.score > x.score + .1)), matches: matches.slice(0, 4) };
}

/** Short-lived handles for "open the second one" or giving work to a match. No saved message text. */
export class History {
	#seen = new Map<string, Thread>();
	constructor(private call: Call, private peers: string[]) {}
	get(id: string) { return this.#seen.get(id); }
	remember(id: string, t: Thread) {
		this.#seen.set(id, t);
		if (this.#seen.size > 24) this.#seen.delete(this.#seen.keys().next().value!);
	}

	async lookup(query: string, open: boolean, signal: AbortSignal) {
		const chosen = this.get(query);
		if (chosen && open) return { target: chosen };
		const end = Date.now() + 4000; // only a limit: a busy server can take seconds, and no answer at all is worse
		const call: Call = async (name, args) => {
			signal.throwIfAborted();
			const left = end - Date.now();
			if (left <= 0) throw new Error("T3 search timed out.");
			const timer = Promise.withResolvers<never>();
			const id = setTimeout(() => timer.reject(new Error("T3 search timed out.")), Math.min(left, args.environmentId || name === "t3_environment_links" ? 900 : 2500));
			const stop = new AbortController();
			try { return await Promise.race([this.call(name, args, AbortSignal.any([signal, stop.signal])), timer.promise]); }
			finally { clearTimeout(id); stop.abort(); }
		};
		const { clear, matches } = await findHistory(call, query, this.peers);
		signal.throwIfAborted();
		if (open && clear) return { target: matches[0].thread };
		const options = matches.map(({ thread, excerpts, date }) => {
			const id = "h" + crypto.randomUUID().slice(0, 6);
			this.remember(id, thread);
			return { id, title: thread.title, ...thread.settled && { settled: true }, date, excerpts };
		});
		return { options };
	}
}
