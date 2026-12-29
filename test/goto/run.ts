// Asks goTo for each request in a private set of cases, against a saved copy of the user's real threads, tabs, pages and apps.
// bun test/goto/run.ts [--held] [--heard] [--code] [words]   --heard uses what the recognizer made of it spoken, --code leaves the model out.
// The cases and the copy hold his real titles, so they stay out of git: RIFF_GOTO_DATA, by default ~/.cache/riff/goto.
import { homedir } from "node:os";
const D = process.env.RIFF_GOTO_DATA ?? homedir() + "/.cache/riff/goto", arg = (n: string) => process.argv.includes("--" + n), only = process.argv.slice(2).filter(a => !a.startsWith("--")).join(" ");
if (arg("code")) process.env.RIFF_GOTO_MODEL = "";
const { goTo, load, parse, likely } = await import("../../server/mac/places.ts"), { warm, limits } = await import("../../server/astra.ts"), { isHis } = await import("../../server/owner.ts");
const { CASES, held } = await import(`${D}/${process.env.RIFF_GOTO_CASES ?? "cases"}.ts`), json = (n: string) => Bun.file(`${D}/${n}.json`).json();
const [threads, about, pages, heard, apps]: any[] = await Promise.all([json("raw-threads"), json("raw-about"), json("raw-pages"), arg("heard") ? json((process.env.RIFF_GOTO_CASES ?? "cases").replace("cases", "heard")) : {}, json("raw-apps")]);
const rows = threads.flatMap((h: any) => { const names = new Map(h.projects.map((p: any) => [p.id, p.title])); return h.threads.map((t: any) => ({ env: decodeURIComponent(/(?:v2|threads)\/([^/]+)\//.exec(t.link)![1]), host: h.host, id: t.threadId, title: t.title, project: names.get(t.projectId) ?? "", at: Date.parse(t.updatedAt), status: t.status, ...(!isHis(t) && { by: t.startedBy.displayName }), ...(t.group && { group: t.group.name }), about: String(about[h.host + " " + t.threadId]?.[0]?.[1] ?? "").replace(/^\$recall\S*\s*/, "").replace(/\s+/g, " ") })); });
let t = performance.now(); await load({ rows, pages: pages.known, apps, now: pages.at }); console.log(`${rows.length} threads, ${pages.known.length} pages, list built in ${Math.round(performance.now() - t)} ms`);
if (!arg("code")) { warm(); await Bun.sleep(1500); }
const tag = (p: any) => p && `${p.kind === "thread" ? "T" : p.kind === "app" ? "A" : "P"}:${p.name}${p.kind === "tab" || p.kind === "page" ? " | " + p.id : ""}`, is = (p: any, list?: string[]) => !!list?.some(w => new RegExp(`^(?:${w})$`, "i").test(tag(p)));
const count: Record<string, any> = {}, code: number[] = [], model: number[] = [], groups: Record<string, any> = {};
for (const c of CASES.filter((c: any) => only ? c.say.toLowerCase().includes(only.toLowerCase()) : held(c) === arg("held"))) {
	const say = heard[c.say] ?? c.say; t = performance.now(); let r: any;
	const off = AbortSignal.timeout(9000);
	r = await goTo(say, { recent: [] }, off);
	const ms = performance.now() - t, failed = off.aborted ? "in time" : "", thought = ms > 200; (thought ? model : code).push(ms); if (thought && !arg("code")) await Bun.sleep(1500); // he never asks twice in a second
	const got = r?.open ? is(r.open, c.open) ? "right" : "WRONG" : r?.ties ? c.ask && r.ties.filter((p: any) => is(p, c.ask)).length > 1 ? "right" : r.ties.some((p: any) => is(p, c.open)) ? "asked" : "asked badly" : c.none || c.not ? "right" : "passed";
	count[got] = (count[got] ?? 0) + 1; (groups[c.group] ??= {})[got] = (groups[c.group][got] ?? 0) + 1;
	if (got !== "right" || only) {
		const a = parse(say), list = a && got === "passed" ? likely(a) : [];
		console.log(`${got} ${Math.round(ms)} ms: ${say}\n     got ${r?.open ? tag(r.open) : r?.ties ? r.ties.map(tag).join("  //  ") : "nothing " + failed}${a ? ` | read as ${JSON.stringify(a)}` : " | not a go-to"}${list.length ? ` | on the list: ${list.some(i => is(i.place, c.open ?? c.ask))}` : ""}`);
	}
}
const mid = (x: number[], q: number) => Math.round(x.toSorted((a, b) => a - b)[Math.min(x.length - 1, Math.floor(x.length * q))] ?? 0);
console.log(count, groups); console.log(`code: ${code.length}, median ${mid(code, .5)}, p90 ${mid(code, .9)} ms. model: ${model.length}, median ${mid(model, .5)}, p90 ${mid(model, .9)} ms. Week used ${limits.used ?? "?"}%`);
process.exit();
