// His threads, and a teammate's when he names one: by title, project, group, how it began and what was said in it.
// Names come from a recognizer and titles are full of nicknames, so near spellings count, and what's close is listed rather than guessed at.
import { isHis, isOwner, OWNER, PERSON } from "../owner.ts";
import { remembers } from "../memory.ts";
import { aboutSomething, allThreads, lookAway, machines, scan, teammate, teammates, threadKey, threadOf, whoIs, type Row } from "../mac/places.ts";
import { unless } from "./mcp.ts";
import type { AppThread, T3App } from "./app.ts";
import type { Thread } from "./threads.ts";

type Call = (tool: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;
export type Order = "created" | "active" | "best";
export type Listed = { thread: Thread; title: string; project?: string; owner: string; created?: string; active?: string; status?: string; /** Words from it that match. */ said?: string };
export type Found = { /** The one he means, when it's plain. */ sure?: Listed; matches: Listed[]; /** Not matches: the newest from whoever he named, as a title can be nothing like what he said. */ newest: Listed[]; notes: string[] };

/** Nothing, when it fails, takes too long or he stops it, and then the request itself is dropped too. */
const soon = <T>(run: (stop: AbortSignal) => Promise<T>, ms: number, signal: AbortSignal) => { const stop = AbortSignal.any([signal, AbortSignal.timeout(ms)]); return unless(run(stop), stop).catch(() => undefined); };
const when = (ms?: number) => { if (!ms) return; const m = (Date.now() - ms) / 60_000; return new Date(ms).toLocaleString("sv-SE").slice(0, 16) + (m < 90 ? ` (${Math.max(1, Math.round(m))} min ago)` : m < 2160 ? ` (${Math.round(m / 60)} h ago)` : ""); };
const time = (s?: string) => Date.parse(s ?? "") || undefined;
/** Without an owner it isn't his to write in. */
const fromApp = (t: AppThread, who?: Row["person"]): Row => {
	const person = t.owner?.personId || t.owner?.displayName ? { id: t.owner.personId ?? t.owner.displayName!, name: t.owner.displayName ?? t.owner.personId! } : who;
	return { env: t.environmentId, host: t.host ?? "", id: t.threadId, title: t.title, project: t.project ?? "", settled: t.settled, archived: t.archived, status: t.status, created: time(t.createdAt), at: time(t.updatedAt) ?? 0, person, by: person ? isOwner(person.id) || !who && isHis({ startedBy: { personId: person.id } }) ? undefined : person.name : "someone else", app: true };
};

async function byTitle(call: Call, query: string, signal: AbortSignal) {
	const words = [...new Set(query.match(/[\p{L}\p{N}]{4,}/gu) ?? [])].sort((a, b) => +/^\p{Lu}/u.test(b) - +/^\p{Lu}/u.test(a) || b.length - a.length).slice(0, 4);
	const [projects, ...found] = await Promise.all([soon(s => call("t3_project_list", { limit: 100 }, s), 900, signal), ...words.map(titleContains => soon(s => call("t3_thread_list", { allProjects: true, includeSubagents: false, limit: 100, titleContains }, s), 900, signal))]);
	const names = new Map<string, string>((projects?.projects ?? []).map((p: any) => [p.id, p.title]));
	return found.flatMap(p => p?.threads ?? []).flatMap((t): Row[] => { const env = decodeURIComponent(/\/(?:v2|threads)\/([^/]+)\//.exec(t.link ?? "")?.[1] ?? ""); return env && !t.parentThreadId ? [fromT3(t, env, "", names.get(t.projectId))] : []; });
}
const fromT3 = (t: any, env: string, host: string, project = ""): Row => ({ env, host, id: t.threadId, title: t.title, project, projectId: t.projectId, settled: t.settled, archived: t.archived, status: t.status, created: time(t.createdAt), at: time(t.updatedAt) ?? 0, by: !PERSON || isOwner(t.startedBy?.personId) ? undefined : t.startedBy?.displayName || "someone else", person: t.startedBy?.personId ? { id: t.startedBy.personId, name: t.startedBy.displayName ?? t.startedBy.personId } : undefined });

/** A question about past work says itself where to look, so that's looked up before the model is asked, which saves a whole round. It can still look further. */
export function pastWork(said?: string): { name: string; args: object }[] | undefined {
	const words = said?.trim() ?? "", ask = /^(?:(?:hey|okay|ok|so|um|uh|and|riff|please|(?:can|could|would) you)[, ]+)*(.*)$/is.exec(words)![1];
	if (!/\b(?:what|which|who|whose|where|when|why|how|did|does|was|were|has|have|remember)\b/i.test(ask) || /^(?:open|go|take|bring|pull|switch|close|start|create|make|build|fix|tell (?!me\b)|ask|send|message|put|add|change|stop|cancel|archive|rename|move|reply|answer|write|draft|run|delete|remove|kill|fork|scroll|click|press|copy|paste|edit|settle|pin|have|type|where(?:['’]s| is) the)\b/i.test(ask) || /\b(?:and|then) (?:open|send|tell|ask|message|start|make|put|fix|change|write)\b/i.test(ask)) return;
	if (words.split(/\s+/).length < (words.endsWith("?") ? 4 : 5) || /(?:[,…-]|\b(?:the|an?|to|of|for|with|about|and|or|but|if|we|you|remember|did|is|was|that|this|our|my|never ?mind|forget it|scratch that))\W*$/i.test(ask) && !/\?\s*$/.test(ask)) return; // he may not be done
	const out: { name: string; args: object }[] = [], decided = /\bwhy (?:did|do|didn['’]?t|don['’]?t|were|are|aren['’]?t) we\b|\b(?:did|have) we (?:ever )?(?:decided?|agreed?|settled?|chosen?|choose|learned?|tr(?:y|ied))\b/i.test(ask);
	const named = /(?:(?:(?<=[\p{Ll},] )(\p{Lu}[\w-]*)|\b(\p{Lu}[\w-]*)['’]s) )?\b(?:project memory|memory (?:for|of|about))\b/u.exec(ask), project = named?.[1] ?? named?.[2]; // a capital at the start is only a sentence
	const here = /\bthis (?:T3 )?thread\b/i.test(ask);
	if (remembers && !here && (decided || named || /\b(?:do|did) you remember\b|\b(?:in|from|your|our|saved) memory\b/i.test(ask))) out.push({ name: "memory", args: { query: ask.replace(/\b(?:(?:look|check|search) )?(?:(?:in|from|through|at) )?(?:the |my |our |your )?(?:\p{Lu}[\w-]*(?:['’]s)? )?(?:project )?memory\b[.,:;]?/u, "").trim() || ask, ...project && { project } } });
	if (here) out.push({ name: "history", args: { query: ask, thread: "here" } });
	else if (decided) out.push({ name: "history", args: { query: ask } });
	else if (!out.length && /\b(?:which|what)\b[^.?!]{0,60}\bthreads?\b/i.test(ask) && !teammate(ask)) {
		const query = ask.match(/[^.?!]*\bthreads?\b[^.?!]*/i)![0].trim();
		out.push({ name: "threads", args: { query, .../\b(?:newest|latest|most recent)\b/i.test(query) && { sort: "created" } } });
	}
	return out.length ? out : undefined;
}

export async function findThreads(call: Call, app: Partial<Pick<T3App, "threads">>, { query = "", who = "", sort }: { query?: string; who?: string; sort?: Order }, signal: AbortSignal): Promise<Found> {
	if (!aboutSomething(query)) { sort ??= /\b(?:working|active)\b/i.test(query) ? "active" : "created"; query = ""; }
	const notes: string[] = [], self = !who.trim() || /^(?:me|my|mine|i|his|him|himself)$/i.test(who.trim()) || who.trim().toLowerCase() === OWNER.toLowerCase(), order = sort ?? (query.trim() ? "best" : "created");
	let named = self ? [] : whoIs(who); const away = !self && !named.some(p => isOwner(p.id));
	const mayBe = (r: Row) => !r.archived && (away ? r.app && !r.person || named.some(p => p.id === r.person?.id) : !r.by);
	const wordings = query.split("|").map(s => s.trim()).filter(Boolean).slice(0, 3);
	const asked = app.threads && (away || !allThreads().length) ? soon(() => app.threads!({ ...away && { person: named.length === 1 ? named[0].id : who }, order: order === "active" ? "active" : "created", limit: 100 }), 2000, signal) : undefined;
	const said = Promise.all((machines(away).length ? machines(away) : [{ host: "", env: undefined }]).flatMap(({ host, env }) => wordings.map(async words => {
		const r = await soon(s => call("t3_thread_search", { ...env && { environmentId: env }, allProjects: true, query: words, limit: 10 }, s), 900, signal);
		return ((r?.matches ?? []) as any[]).map(m => ({ ...m, host, env, sure: [.2, .2, .45][words.split(/\s+/).length] ?? .6 }));
	})));
	// Just started, with no list yet: T3 can still look by title.
	const [early = [], hits, extra] = await Promise.all([allThreads().length ? undefined : byTitle(call, query, signal), said, asked, away ? lookAway(900, signal) : undefined]); signal.throwIfAborted();
	if (away && !named.length) named = whoIs(who); // the first look at their machines may only just be in
	const all = new Map([...early, ...allThreads()].map(r => [threadKey(r.env, r.id), r]));
	if (away && !named.length && extra?.length) named = [...new Map(extra.flatMap(t => fromApp(t).person ?? []).map(p => [p.id, p])).values()].filter(p => !isOwner(p.id));
	for (const t of extra ?? []) { const id = threadKey(t.environmentId, t.threadId), r = fromApp(t), had = all.get(id); all.set(id, had ? { ...had, title: r.title, at: Math.max(had.at, r.at), created: had.created ?? r.created, status: r.status ?? had.status } : r); }
	if (away && !named.length) notes.push(`T3 knows nobody called ${JSON.stringify(who)}. People it does know: ${teammates().join(", ") || "none"}.`);
	if (away && !extra?.length) notes.push(`Some of ${named[0]?.name ?? who}'s threads may only be in T3's own sidebar or Search (their machine isn't linked here). If none of these is it, look there with your screen tools before saying it can't be found.`);

	// One the list doesn't have yet is looked up, so it gets its owner and dates like the rest.
	const quote = new Map<string, string>(), sure = new Map<string, number>(), fresh = new Map<string, any>();
	for (const h of hits.flat()) { const env = h.env ?? decodeURIComponent(/\/(?:v2|threads)\/([^/]+)\//.exec(h.link ?? "")?.[1] ?? ""), id = threadKey(env, h.threadId); sure.set(id, Math.max(sure.get(id) ?? 0, h.sure)); if (h.source !== "title" && !quote.has(id)) quote.set(id, String(h.snippet ?? "").replace(/\s+/g, " ").slice(0, 200)); if (!all.has(id)) fresh.set(id, { ...h, at: env }); }
	await Promise.all([...fresh].slice(0, 8).map(async ([id, h]) => {
		const t = (await soon(s => call("t3_thread_read", { ...h.env && { environmentId: h.env }, threadId: h.threadId, limit: 1, runLimit: 1 }, s), 900, signal))?.thread; if (!t || t.parentThreadId) return;
		all.set(id, fromT3({ ...t, threadId: h.threadId }, h.at, h.host));
	}));
	signal.throwIfAborted();

	const rows = [...all.values()].filter(mayBe), score = scan(query, rows), of = (r: Row) => Math.max(score.get(r) ?? 0, sure.get(threadKey(r.env, r.id)) ?? 0);
	const by: Record<Order, (a: Row, b: Row) => number> = { created: (a, b) => (b.created ?? 0) - (a.created ?? 0), active: (a, b) => b.at - a.at, best: (a, b) => of(b) - of(a) || +!!a.settled - +!!b.settled || b.at - a.at };
	const list = (r: Row): Listed => ({ thread: threadOf(r), title: r.title, ...r.project && { project: r.project }, owner: r.by && !r.person ? "unknown" : r.by ?? (away ? r.person?.name ?? who : OWNER), created: when(r.created), active: when(r.at), status: r.settled ? "settled" : r.status, ...quote.get(threadKey(r.env, r.id)) && { said: quote.get(threadKey(r.env, r.id)) } });
	if (!query.trim()) { const sorted = rows.sort(by[order]); return { sure: extra?.length || !away ? sorted[0] && list(sorted[0]) : undefined, matches: sorted.slice(0, 8).map(list), newest: [], notes }; }
	const top = Math.max(0, ...rows.map(of)), good = rows.filter(r => of(r) >= Math.max(.4, top - .3)).sort((a, b) => of(b) - of(a) || by[order](a, b)).slice(0, 12).sort(by[order]), strong = good.filter(r => of(r) >= Math.max(.75, top - .12));
	const one = order === "best" && strong.length > 1 ? undefined : strong[0];
	return { sure: one && list(one), matches: good.slice(0, 8).map(list), newest: away ? rows.filter(r => !good.includes(r)).sort(by.created).slice(0, 6).map(list) : [], notes };
}
