// Runs a project's own Tailwind 4 to answer questions about its classes. A separate process, because it loads the project's
// packages and plugins, which don't belong inside Riff. Usage: bun tailwind-worker.ts <css entry>; one JSON request per line.
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import postcss from "postcss";

const entry = process.argv[2], req = createRequire(entry);
const say = (m: object) => process.stdout.write(JSON.stringify(m) + "\n");

const tw: any = await import(req.resolve("tailwindcss"));
const ds = await (tw.__unstable__loadDesignSystem ?? tw.default?.__unstable__loadDesignSystem)(await readFile(entry, "utf8"), {
	base: dirname(entry),
	loadStylesheet: async (id: string, base: string) => {
		const path = id.startsWith(".") || id.startsWith("/") ? resolve(base, id) : id === "tailwindcss" ? join(dirname(req.resolve("tailwindcss/package.json")), "index.css") : req.resolve(id.endsWith(".css") ? id : id + "/index.css");
		return { path, base: dirname(path), content: await readFile(path, "utf8") };
	},
	loadModule: async (id: string, base: string) => { const path = id.startsWith(".") ? resolve(base, id) : req.resolve(id); return { path, base: dirname(path), module: (await import(path)).default }; },
});

/** Resolve theme variables and rem arithmetic, so `calc(var(--spacing) * 4)`, `1rem` and `16px` compare equal. */
const theme = (name: string): string | undefined => { try { return ds.resolveThemeValue(name, true) ?? undefined; } catch { return undefined; } };
function plain(value: string, depth = 0): string {
	let v = value.trim().toLowerCase().replace(/\bwhite\b(?!-)/g, "#ffffff").replace(/\bblack\b(?!-)/g, "#000000");
	if (depth < 5) v = v.replace(/var\((--[\w-]+)(?:,\s*([^()]*(?:\([^()]*\))?[^()]*))?\)/g, (all, n, fall) => n.startsWith("--tw-") ? (fall ? plain(fall, depth + 1) : all) : plain(theme(n) ?? fall ?? all, depth + 1));
	v = v.replace(/calc\(\s*(-?[\d.]+)(rem|px)?\s*\*\s*(-?[\d.]+)\s*\)/g, (_, a, u, b) => +(a * b).toFixed(4) + (u ?? "")).replace(/(^|[\s(,])\.(\d)/g, "$10.$2");
	v = v.replace(/(-?[\d.]+)rem/g, (_, n) => +(n * 16).toFixed(3) + "px").replace(/(^|\s)0px/g, "$10");
	return v.replace(/#([\da-f])([\da-f])([\da-f])(?![\da-f])/g, "#$1$1$2$2$3$3").replace(/\s+/g, " ");
}
function decls(cls: string): Record<string, string> | undefined {
	const css = ds.candidatesToCss([cls])[0];
	if (!css) return;
	const out: Record<string, string> = {};
	postcss.parse(css).walkDecls(d => { if (!d.prop.startsWith("--") && (d.parent as any)?.name !== "property") out[d.prop] = d.value; });
	return out;
}
const long: Record<string, string[]> = { padding: ["padding-block", "padding-inline"], margin: ["margin-block", "margin-inline"], "padding-block": ["padding-top", "padding-bottom"], "padding-inline": ["padding-left", "padding-right"], "margin-block": ["margin-top", "margin-bottom"], "margin-inline": ["margin-left", "margin-right"],
	gap: ["row-gap", "column-gap"], inset: ["top", "right", "bottom", "left"], size: ["width", "height"], "border-radius": ["border-top-left-radius", "border-top-right-radius", "border-bottom-left-radius", "border-bottom-right-radius"], background: ["background-color"], "border": ["border-width", "border-style", "border-color"], "text-decoration": ["text-decoration-line"] };
const leaves = (p: string): string[] => long[p]?.flatMap(leaves) ?? [p];
/** Setting `now` makes the class that sets only `was` pointless. */
const covers = (now: string[], was: string[]) => was.length > 0 && was.every(p => now.includes(p));

// Every class the project offers, by what it does. The first, shortest name wins; ones that also set a line height count for font size.
// The project's own token names, preferred over Tailwind's defaults when both give the same value.
const mine = new Set([...(await readFile(entry, "utf8")).matchAll(/--(?:color|text|radius|shadow|font|spacing|leading|tracking|font-weight)-([\w-]+?)\s*:/g)].map(m => m[1]));
const byEffect = new Map<string, string>();
const names: string[] = ds.getClassList().map((c: any) => Array.isArray(c) ? c[0] : c.name ?? c);
const sheets: (string | null)[] = ds.candidatesToCss(names);
const extra = (p: string) => p === "line-height" || p === "letter-spacing";
names.forEach((name, i) => {
	if (!sheets[i] || /["[]/.test(name)) return;
	const d = decls(name)!, keys = Object.keys(d), main = keys.filter(k => keys.length === 1 || !(extra(k) || (k === "border-style" && d[k].includes("--tw-"))));
	if (main.length !== 1) return;
	const key = `${main[0]}:${plain(d[main[0]])}`, had = byEffect.get(key), cost = (name: string) => name.length + (mine.has(name.replace(/^[a-z]+-/, "")) ? 0 : 100);
	if (!had || cost(name) < cost(had)) byEffect.set(key, name);
});
const root: Record<string, string> = { padding: "p", "padding-top": "pt", "padding-right": "pr", "padding-bottom": "pb", "padding-left": "pl", "padding-inline": "px", "padding-block": "py", margin: "m", "margin-top": "mt", "margin-right": "mr", "margin-bottom": "mb", "margin-left": "ml", "margin-inline": "mx", "margin-block": "my",
	gap: "gap", "row-gap": "gap-y", "column-gap": "gap-x", width: "w", height: "h", "min-width": "min-w", "min-height": "min-h", "max-width": "max-w", "max-height": "max-h", top: "top", right: "right", bottom: "bottom", left: "left", inset: "inset", "z-index": "z", "flex-basis": "basis",
	"font-size": "text", "line-height": "leading", "letter-spacing": "tracking", "font-weight": "font", color: "text", "background-color": "bg", "border-radius": "rounded", "border-width": "border", "border-color": "border", opacity: "opacity", "box-shadow": "shadow", rotate: "rotate", "aspect-ratio": "aspect", "grid-template-columns": "grid-cols", "outline-color": "outline", fill: "fill", stroke: "stroke", "transition-duration": "duration" };
const spacing = parseFloat(plain(theme("--spacing") ?? "0.25rem")) || 4;

function pick(prop: string, value: string): string[] | undefined {
	if (prop === "background") prop = "background-color";
	const want = plain(value), parts = want.match(/(?:[^\s(]+(?:\([^)]*\))?)+/g) ?? [];
	const token = /^var\(--([\w-]+)\)$/.exec(value.trim())?.[1];
	if (token && root[prop]) { // They named a token, so use its own utility.
		const c = `${root[prop]}-${token.replace(/^(color|text|radius|shadow|font|spacing|leading|tracking|font-weight)-/, "")}`, d = decls(c);
		if (d && plain(d[prop] ?? "") === want) return [c];
	}
	const exact = byEffect.get(`${prop}:${want}`);
	if (exact) return [exact];
	if (/^(padding|margin)$/.test(prop) && parts.length > 1) {
		const [t, r = t, b = t, l = r] = parts as [string, string?, string?, string?];
		const four = t === b && r === l ? [[`${prop}-block`, t], [`${prop}-inline`, r]] : [[`${prop}-top`, t], [`${prop}-right`, r], [`${prop}-bottom`, b], [`${prop}-left`, l]];
		const all = four.map(([p, v]) => pick(p, v));
		return all.every(Boolean) ? all.flat() as string[] : undefined;
	}
	if (prop === "border" && parts.length === 3) { const all = [["border-width", parts[0]], ["border-style", parts[1]], ["border-color", parts[2]]].map(([p, v]) => pick(p, v)); return all.every(Boolean) ? (all.flat() as string[]).filter(c => c !== "border-solid") : undefined; }
	const r = root[prop];
	if (!r) return;
	const px = /^(-?[\d.]+)px$/.exec(want)?.[1], tries: string[] = [];
	if (px && /^(padding|margin|gap|row-gap|column-gap|width|height|min-|max-|top|right|bottom|left|inset)/.test(prop) && Number.isInteger(+px / spacing * 4)) tries.push(`${+px < 0 ? "-" : ""}${r}-${Math.abs(+px / spacing)}`);
	const safe = value.trim().replace(/\s+/g, "_");
	tries.push(`${r}-[${safe}]`, `${r}-[${prop.includes("color") || prop === "color" ? "color" : "length"}:${safe}]`);
	return tries.map(c => [c]).find(([c]) => { const d = decls(c); return d && plain(d[prop] ?? "") === want; });
}

/** Trade the classes that set these properties for ones with the new values. */
function swap(classes: string[], variants: string, wanted: [string, string][]) {
	const remove = new Set<string>(), add: string[] = [];
	for (const [prop, value] of wanted) {
		const got = pick(prop, value);
		if (!got) return null;
		const now = leaves(prop);
		for (const c of classes) {
			const cut = c.lastIndexOf(":", c.includes("[") ? c.indexOf("[") : undefined) + 1;
			if (c.slice(0, cut) !== variants) continue;
			const d = decls(c.slice(cut));
			if (d && covers([...now, ...(prop === "font-size" ? ["line-height"] : [])], Object.keys(d).filter(k => !(prop === "font-size" && extra(k)) || prop !== "font-size").flatMap(leaves))) remove.add(c);
		}
		add.push(...got.map(c => variants + c));
	}
	const out = { remove: [...remove].filter(c => !add.includes(c)), add: [...new Set(add)].filter(c => !classes.includes(c)) };
	// Next to the old class instead of replacing it, the later one in Tailwind's order wins, so the others have to insist.
	const order = new Map<string, bigint | null>(ds.getClassOrder([...out.remove, ...out.add])), last = out.remove.reduce((m, c) => { const o = order.get(c) ?? 0n; return o > m ? o : m; }, -1n);
	return { ...out, beside: out.add.map(c => (order.get(c) ?? 0n) > last ? c : c + "!") };
}
/** CSS for classes the page may not have generated yet, with the theme values they need. */
function css(classes: string[]) {
	const rules = ds.candidatesToCss(classes).filter(Boolean).join("\n"), vars = new Set([...rules.matchAll(/var\((--[\w-]+)/g)].map(m => m[1]));
	return `${[...vars].flatMap(v => { const x = theme(v); return x ? [`:root{${v}:${x}}`] : []; }).join("")}\n${rules}`;
}
say({ ready: true });
for await (const line of createInterface({ input: process.stdin })) {
	const m = JSON.parse(line);
	try { say({ id: m.id, result: m.t === "swap" ? swap(m.classes, m.variants, m.decls) : css(m.classes) }); }
	catch (e) { say({ id: m.id, result: null, error: (e as Error).message }); }
}
