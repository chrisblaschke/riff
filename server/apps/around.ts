// The files a page is made of, so a change that takes several of them can be written in one go: what an element's own file pulls
// in, what pulls that in, and so on up to the page. Code works this out from the imports. Nothing on the page can add to it.
import { dirname, join, normalize } from "node:path";
import type { Project } from "./project.ts";

const CODE = /\.([mc]?[jt]sx?|astro|svelte|vue|html?|css|scss|less)$/, BUDGET = 110_000, MOST = 1500;
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|@import\s+(?:url\()?\s*|<(?:script|link)\b[^>]*?\s(?:src|href)\s*=\s*)["']([^"'\n]+)["']/g;

function resolve(from: string, to: string, all: Set<string>) {
	to = to.replace(/[?#].*$/, "");
	const bases = to.startsWith(".") ? [join(dirname(from), to)] : /^[@~]\//.test(to) ? ["src" + to.slice(1), to.slice(2), "app" + to.slice(1)] : [to.replace(/^\//, ""), "public" + (to.startsWith("/") ? to : "/" + to), join(dirname(from), to)];
	for (const b of bases) for (const end of ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".astro", ".svelte", ".vue", ".css", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"]) { const p = normalize(b + end); if (all.has(p)) return p; }
}

/** `seeds` are the files already known to be behind the change. `names` are ids it's about, looked for in the code, and `words` what
 *  was said, looked for in file names. Returns every file that may be changed, and the ones worth showing at once, likeliest first. */
export async function around(project: Project, seeds: string[], { names, words }: { names: string[]; words: string[] }): Promise<{ all: string[]; show: string[] }> {
	const files = (await project.files()).filter(f => CODE.test(f) && !/(^|\/)(tests?|__tests__|e2e|fixtures?)\/|\.(test|spec)\./.test(f));
	if (files.length > MOST) { const top = new Set(seeds.map(f => f.split("/").slice(0, 2).join("/"))); files.splice(0, files.length, ...new Set([...files.filter(f => seeds.includes(f)), ...files.filter(f => top.has(f.split("/").slice(0, 2).join("/")))].slice(0, MOST))); }
	const have = new Set(files), text = new Map((await Promise.all(files.map(async f => [f, (await project.peek(f)) ?? ""] as const)))), down = new Map<string, string[]>(), up = new Map<string, string[]>();
	for (const [f, t] of text) for (const m of t.matchAll(IMPORT)) { const to = resolve(f, m[1], have); if (to && to !== f) { down.set(f, [...down.get(f) ?? [], to]); up.set(to, [...up.get(to) ?? [], f]); } }
	const score = new Map<string, number>(), reach = (from: string[], by: Map<string, string[]>, first: number) => {
		const out = new Set<string>();
		for (let step = from, s = first; step.length; s /= 2) { const next = new Set(step.flatMap(f => by.get(f) ?? [])); step = [...next].filter(f => !out.has(f) && !seeds.includes(f)); for (const f of step) { out.add(f); score.set(f, Math.max(score.get(f) ?? 0, s)); } }
		return out;
	};
	for (const f of seeds) score.set(f, 1000);
	const above = reach(seeds, up, 60); reach(seeds, down, 40);
	reach([...above], down, 16); // the rest of the page: its other sections, its navigation, its shared scripts
	const about = [...new Set(names)].filter(n => n.length > 2).map(n => new RegExp(`(?<![\\w-])${n.replace(/[^\w-]/g, "\\$&")}(?![\\w-])`)), said = new Set(words.map(w => w.toLowerCase()));
	for (const [f, s] of score) if (s < 1000) score.set(f, s + about.reduce((n, r) => n + (r.test(text.get(f)!) ? 40 : 0), 0) + (f.toLowerCase().split(/[^a-z0-9]+/).slice(0, -1).some(p => p.length > 2 && said.has(p)) ? 30 : 0));
	const all = [...score].sort((a, b) => b[1] - a[1]).map(([f]) => f).filter(f => (text.get(f)?.length ?? 0) < 200_000).slice(0, 120), show: string[] = [];
	let size = 0;
	for (const f of all) { const n = text.get(f)?.length ?? 0; if (seeds.includes(f) || (score.get(f)! >= 40 && size + n < BUDGET)) { show.push(f); size += n; } }
	return { all, show };
}
