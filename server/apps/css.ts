// Edits stylesheets in place: the rule that already sets a property gets the new value, and nothing else in the file changes.
import postcss, { type AtRule, type Declaration, type Root, type Rule as Node } from "postcss";
import type { Rule } from "./facts.ts";

export type Sheet = { file: string; start: number; end: number; text: string };

/** The stylesheets in a file: all of a .css file, or each <style> block of a page or component. */
export function sheets(file: string, text: string): Sheet[] {
	if (/\.(css|scss|less)$/.test(file)) return [{ file, start: 0, end: text.length, text }];
	if (!/\.(html?|astro|svelte|vue)$/.test(file)) return [];
	return [...text.matchAll(/<style\b[^>]*>([^]*?)<\/style>/gi)].map(m => { const start = m.index + m[0].indexOf(">") + 1; return { file, start, end: start + m[1].length, text: m[1] }; });
}
export function parse(css: string): Root | undefined {
	try { const root = postcss.parse(css); return root.toString() === css ? root : undefined; } catch { return undefined; }
}

const tidy = (s: string) => s.replace(/\s+/g, " ").replace(/\s*([>+~,()])\s*/g, "$1").replace(/'/g, '"').replace(/(^|[^:]):(before|after)\b/g, "$1::$2")
	.replace(/\[data-(astro-cid|v|s)-[\w-]*\]|:where\(\.astro-[\w-]+\)|\.(svelte|astro)-[\w]+(?![\w-])/g, "").trim();
const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** CSS modules rename classes but keep the written name inside, as in `_card_1x2y_3` or `page-module__ab12__card`. */
const pattern = (source: string) => tidy(source).split(/(\.-?[_a-zA-Z][\w-]*)/).map((p, i) => i % 2 ? `\\.(?:[\\w-]*_)?${quote(p.slice(1))}(?:_[\\w-]*)?` : quote(p)).join("");
function matches(source: string, live: string) {
	const s = tidy(source), l = tidy(live);
	if (s === l) return 2;
	const a = s.split(","), b = l.split(",");
	if (a.length === b.length && a.every(x => b.includes(x))) return 2;
	return new RegExp(`^${pattern(source)}$`).test(l) ? 1 : 0;
}
const at = (n: Node): AtRule[] => { const out: AtRule[] = []; for (let p: any = n.parent; p && p.type !== "root"; p = p.parent) if (p.type === "atrule") out.push(p); return out; };
const mediaOf = (n: Node) => at(n).filter(a => a.name === "media").map(a => tidy(a.params)).join(" and ");
const full = (n: Node): string => { const p = n.parent as any; return p?.type === "rule" ? n.selector.split(",").map(s => s.includes("&") ? s.replaceAll("&", full(p)) : `${full(p)} ${s.trim()}`).join(",") : n.selector; };

/** The written rule behind one the browser reported. */
export function findRule(root: Root, want: Rule | { selector: string; media?: string }, prop?: string): { rule: Node; score: number } | undefined {
	let best: { rule: Node; score: number } | undefined;
	root.walkRules(rule => {
		const m = matches(full(rule), want.selector);
		if (!m) return;
		const media = mediaOf(rule), wanted = tidy(want.media ?? "");
		if (!!media !== !!wanted) return;
		let score = m + (media === wanted ? 1 : 0);
		if (prop) rule.each(n => { if (n.type === "decl" && (n.prop === prop || prop.startsWith(n.prop + "-") || n.prop.startsWith(prop + "-"))) score += 2; });
		if (!best || score >= best.score) best = { rule, score }; // later rules win ties, as they do in the browser
	});
	return best;
}

/** Longhands that a new shorthand makes pointless. `background` also resets `background-color`, and so on. */
const under = (short: string, prop: string) => prop.startsWith(short + "-") && !(short === "border" && !/^border-((top|right|bottom|left|block|inline)(-(start|end))?(-(width|style|color))?|width|style|color|image(-\w+)?)$/.test(prop));
export function setDecls(rule: Node, wanted: [string, string][]) {
	for (const [prop, value] of wanted) {
		const important = /\s*!important$/.test(value), v = value.replace(/\s*!important$/, "");
		let have: Declaration | undefined, last: Declaration | undefined;
		rule.each(n => { if (n.type === "decl") { if (n.prop === prop) have = n; last = n; } });
		if (v === "delete") { have?.remove(); continue; }
		const later: Declaration[] = [];
		let seen = false;
		rule.each(n => { if (n === have) seen = true; else if (n.type === "decl" && under(prop, n.prop) && (seen || !have)) later.push(n); });
		if (have) { have.value = v; have.important = have.important || important; }
		else if (later[0]) { later[0].replaceWith(postcss.decl({ prop, value: v, important, raws: { ...later[0].raws, value: undefined } as any })); later.shift(); }
		else {
			const inline = !rule.toString().includes("\n");
			rule.append(postcss.decl({ prop, value: v, important, raws: last ? { before: last.raws.before, between: last.raws.between } : inline ? { before: " ", between: ": " } : {} }));
			rule.raws.semicolon = true;
		}
		later.forEach(d => d.remove());
	}
}

/** Every place a custom property is declared. */
export function tokens(root: Root, name?: string) {
	const out: { decl: Declaration; where: string }[] = [];
	root.walkDecls(name ?? /^--/, decl => { const p = decl.parent as any; out.push({ decl, where: p?.type === "atrule" ? "@" + p.name : p?.selector ?? "" }); });
	return out;
}
export const declsOf = (css: string): [string, string][] => { const out: [string, string][] = []; postcss.parse(`x{${css}}`).walkDecls(d => { out.push([d.prop.startsWith("--") ? d.prop : d.prop.toLowerCase(), d.value + (d.important ? " !important" : "")]); }); return out; };
