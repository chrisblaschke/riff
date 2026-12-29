// His threads, and a teammate's when he names one: by title, project, group, how it began and what was said in it.
// Names come from a recognizer and titles are full of nicknames, so near spellings count, and what's close is listed rather than guessed at.
import { isHis, isOwner, OWNER } from "../owner.ts";
import { allThreads, lookAway, machines, scan, teammates, threadKey, threadOf, whoIs, type Row } from "../mac/places.ts";
import type { AppThread, T3App } from "./app.ts";
import type { Thread } from "./threads.ts";

type Call = (tool: string, args: Record<string, unknown>) => Promise<any>;
export type Order = "created" | "active" | "best";
export type Listed = { thread: Thread; title: string; project?: string; owner: string; created?: string; active?: string; status?: string; /** Words from it that match. */ said?: string };
export type Found = { /** The one he means, when it's plain. */ sure?: Listed; matches: Listed[]; /** Not matches: the newest from whoever he named, as a title can be nothing like what he said. */ newest: Listed[]; notes: string[] };

const soon = <T>(p: Promise<T>, ms: number) => Promise.race([p.catch(() => undefined), Bun.sleep(ms).then(() => undefined)]);
const when = (ms?: number) => { if (!ms) return; const m = (Date.now() - ms) / 60_000; return new Date(ms).toLocaleString("sv-SE").slice(0, 16) + (m < 90 ? ` (${Math.max(1, Math.round(m))} min ago)` : m < 2160 ? ` (${Math.round(m / 60)} h ago)` : ""); };
const time = (s?: string) => Date.parse(s ?? "") || undefined;
/** Without an owner it isn't his to write in. */
const fromApp = (t: AppThread, who?: Row["person"]): Row => {
	const person = t.owner?.personId || t.owner?.displayName ? { id: t.owner.personId ?? t.owner.displayName!, name: t.owner.displayName ?? t.owner.personId! } : who;
	return { env: t.environmentId, host: t.host ?? "", id: t.threadId, title: t.title, project: t.project ?? "", settled: t.settled, archived: t.archived, status: t.status, created: time(t.createdAt), at: time(t.updatedAt) ?? 0, person, by: person ? isOwner(person.id) ? undefined : person.name : "someone else", app: true };
};

export async function findThreads(call: Call, app: Partial<Pick<T3App, "threads">>, { query = "", who = "", sort }: { query?: string; who?: string; sort?: Order }, signal: AbortSignal): Promise<Found> {
	const notes: string[] = [], self = !who.trim() || /^(?:me|my|mine|i|his|him|himself)$/i.test(who.trim()) || who.trim().toLowerCase() === OWNER.toLowerCase(), order = sort ?? (query.trim() ? "best" : "created");
	let named = self ? [] : whoIs(who); const away = !self && !named.some(p => isOwner(p.id));
	const mayBe = (r: Row) => !r.archived && (away ? r.app && !r.person || named.some(p => p.id === r.person?.id) : !r.by);
	const wordings = query.split("|").map(s => s.trim()).filter(Boolean).slice(0, 3);
	const asked = app.threads && (away || !allThreads().length) ? soon(app.threads({ ...away && { person: named.length === 1 ? named[0].id : who }, order: order === "active" ? "active" : "created", limit: 100 }), 2000) : undefined;
	const said = Promise.all((machines(away).length ? machines(away) : [{ host: "", env: undefined }]).flatMap(({ host, env }) => wordings.map(async words => {
		const r = await soon(call("t3_thread_search", { ...env && { environmentId: env }, allProjects: true, query: words, limit: 10 }), 900);
		return ((r?.matches ?? []) as any[]).map(m => ({ ...m, host, env }));
	})));
	const [hits, extra] = await Promise.all([said, asked, away ? lookAway(900) : undefined]); signal.throwIfAborted();
	if (away && !named.length) named = whoIs(who); // the first look at their machines may only just be in
	const all = new Map(allThreads().map(r => [threadKey(r.env, r.id), r]));
	if (away && !named.length && extra?.length) named = [...new Map(extra.flatMap(t => fromApp(t).person ?? []).map(p => [p.id, p])).values()].filter(p => !isOwner(p.id));
	for (const t of extra ?? []) { const id = threadKey(t.environmentId, t.threadId), r = fromApp(t), had = all.get(id); all.set(id, had ? { ...had, title: r.title, at: Math.max(had.at, r.at), created: had.created ?? r.created, status: r.status ?? had.status } : r); }
	if (away && !named.length) notes.push(`T3 knows nobody called ${JSON.stringify(who)}. People it does know: ${teammates().join(", ") || "none"}.`);
	if (away && !extra?.length) notes.push(`Some of ${named[0]?.name ?? who}'s threads may only be in T3's own sidebar or Search (their machine isn't linked here). If none of these is it, look there with your screen tools before saying it can't be found.`);

	// One the list doesn't have yet is looked up, so it gets its owner and dates like the rest.
	const quote = new Map<string, string>(), fresh = new Map<string, any>();
	for (const h of hits.flat()) { const env = h.env ?? decodeURIComponent(/\/(?:v2|threads)\/([^/]+)\//.exec(h.link ?? "")?.[1] ?? ""), id = threadKey(env, h.threadId); if (h.source !== "title" && !quote.has(id)) quote.set(id, String(h.snippet ?? "").replace(/\s+/g, " ").slice(0, 200)); if (!all.has(id)) fresh.set(id, { ...h, at: env }); }
	await Promise.all([...fresh].slice(0, 8).map(async ([id, h]) => {
		const t = (await soon(call("t3_thread_read", { ...h.env && { environmentId: h.env }, threadId: h.threadId, limit: 1, runLimit: 1 }), 900))?.thread; if (!t || t.parentThreadId) return;
		all.set(id, { env: h.at, host: h.host, id: h.threadId, title: t.title, project: "", projectId: t.projectId, settled: t.settled, archived: t.archived, status: t.status, created: time(t.createdAt), at: time(t.updatedAt) ?? 0, by: isHis(t) ? undefined : t.startedBy.displayName || "someone else", person: t.startedBy?.personId ? { id: t.startedBy.personId, name: t.startedBy.displayName ?? t.startedBy.personId } : undefined });
	}));
	signal.throwIfAborted();

	const rows = [...all.values()].filter(mayBe), score = scan(query, rows), of = (r: Row) => Math.max(score.get(r) ?? 0, quote.has(threadKey(r.env, r.id)) ? .6 : 0);
	const by: Record<Order, (a: Row, b: Row) => number> = { created: (a, b) => (b.created ?? 0) - (a.created ?? 0), active: (a, b) => b.at - a.at, best: (a, b) => of(b) - of(a) || +!!a.settled - +!!b.settled || b.at - a.at };
	const list = (r: Row): Listed => ({ thread: threadOf(r), title: r.title, ...r.project && { project: r.project }, owner: r.app && !r.person ? "unknown" : r.by ?? (away ? r.person?.name ?? who : OWNER), created: when(r.created), active: when(r.at), status: r.settled ? "settled" : r.status, ...quote.get(threadKey(r.env, r.id)) && { said: quote.get(threadKey(r.env, r.id)) } });
	if (!query.trim()) { const sorted = rows.sort(by[order]); return { sure: extra?.length || !away ? sorted[0] && list(sorted[0]) : undefined, matches: sorted.slice(0, 8).map(list), newest: [], notes }; }
	const top = Math.max(0, ...rows.map(of)), good = rows.filter(r => of(r) >= Math.max(.4, top - .3)).sort(by.best).slice(0, 12).sort(by[order]), strong = good.filter(r => of(r) >= Math.max(.75, top - .12));
	const sure = order === "best" && strong.length > 1 ? undefined : strong[0];
	return { sure: sure && list(sure), matches: good.slice(0, 8).map(list), newest: away ? rows.filter(r => !good.includes(r)).sort(by.created).slice(0, 6).map(list) : [], notes };
}
