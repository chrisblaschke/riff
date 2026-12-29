// Which CSS a hand edit should change. Reads the page's live stylesheets, so it works on any page, and prefers the
// rule or token that already sets the value over adding a new one.
import { idOf } from "./handles.ts";

export type Css = { t: "css"; sel: string; wrap: string[]; decls: [string, string][] };
export type Attr = { t: "attr"; id: string; name: string; value: string };
/** On a real site: a new look for one element, or (without `only`) everything its code makes. The source writer decides where it goes. */
export type Style = { t: "style"; id: string; css: string; only?: boolean; peers: Element[] };
type Hit = { rule: CSSStyleRule; wrap: string[]; branch: string; list: boolean; layer: number; spec: number; n: number };
/** One property on one or more elements, and the place in the CSS that decides it. */
export type Target = { els: Element[]; prop: string; as: string; sel: string; wrap: string[]; text?: string; box?: string[]; token?: string; reach: number; attrs: Attr[]; on?: Omit<Style, "t" | "css">[] };

let shares: ((el: Element) => Element[]) | undefined;
/** This page is someone's real site, and here is how to tell which elements come from the same code. */
export const onSite = (f: typeof shares) => { shares = f; };

const SIDES = ["top", "right", "bottom", "left"];
const STATE = /:(hover|focus|active|visited|target)|::|:(before|after|first-l)/;

/** Split on `mark` outside brackets. */
function split(s: string, mark: RegExp) {
	const out: string[] = [];
	let depth = 0, from = 0;
	for (let i = 0; i < s.length; i++) {
		if ("([".includes(s[i])) depth++; else if (")]".includes(s[i])) depth--;
		else if (!depth && mark.test(s[i])) { out.push(s.slice(from, i)); from = i + 1; }
	}
	return [...out, s.slice(from)].map(x => x.trim()).filter(Boolean);
}
function weight(sel: string) {
	let ids = 0, classes = 0, tags = 0;
	const s = sel.replace(/:where\([^)]*\)/g, "").replace(/:(is|not|has)\(/g, " ").replace(/\[[^\]]*\]/g, () => { classes++; return ""; });
	for (const m of s.matchAll(/#[\w-]+|\.(?:\\.|[\w-])+|::[\w-]+|:[\w-]+(?:\([^)]*\))?|[a-z][\w-]*/gi)) {
		if (m[0][0] === "#") ids++; else if (/^(\.|:[^:])/.test(m[0])) classes++; else tags++;
	}
	return ids * 1e6 + classes * 1e3 + tags;
}

export type Found = { sheet: CSSStyleSheet; list: CSSRuleList; rule: CSSStyleRule; wrap: string[]; layer: number };
/** Every style rule that applies at this width, in order. */
export function rules(all = false): Found[] {
	const out: Found[] = [], layers: string[] = [];
	const walk = (sheet: CSSStyleSheet, list: CSSRuleList, wrap: string[], layer: number) => {
		for (const r of list) {
			if (r instanceof CSSStyleRule) out.push({ sheet, list, rule: r, wrap, layer });
			else if (r instanceof CSSMediaRule) { if (all || matchMedia(r.conditionText).matches) walk(sheet, r.cssRules, [...wrap, `@media ${r.conditionText}`], layer); }
			else if (r instanceof CSSSupportsRule) { if (CSS.supports(r.conditionText)) walk(sheet, r.cssRules, [...wrap, `@supports ${r.conditionText}`], layer); }
			else if (r instanceof CSSLayerStatementRule) { for (const n of r.nameList) if (!layers.includes(n)) layers.push(n); }
			else if (r instanceof CSSLayerBlockRule) { if (!layers.includes(r.name)) layers.push(r.name); walk(sheet, r.cssRules, [...wrap, `@layer ${r.name}`], layers.indexOf(r.name)); }
			else if (r instanceof CSSImportRule && r.styleSheet) open(r.styleSheet, wrap, layer);
		}
	};
	const open = (s: CSSStyleSheet, wrap: string[], layer: number) => { let list; try { list = s.cssRules; } catch { return; } if (!s.disabled) walk(s, list, wrap, layer); };
	for (const s of [...document.styleSheets, ...document.adoptedStyleSheets]) if (!own.has(s)) open(s, [], 1e6);
	return out;
}
/** Sheets the editor itself adds to the document. */
export const own = new Set<CSSStyleSheet>();

const fits = (el: Element, sel: string) => { try { return el.matches(sel); } catch { return false; } };
export const matching = (sel: string) => { try { return [...document.querySelectorAll(sel)].filter(e => !e.localName.startsWith("riff-")); } catch { return []; } };
export function hits(el: Element, from = rules()): Hit[] {
	const out: Hit[] = [];
	from.forEach(({ rule, wrap, layer }, n) => {
		if (!fits(el, rule.selectorText.replace(STATE, ":not(*)$&")) && !rule.selectorText.includes(",")) return;
		const parts = split(rule.selectorText, /,/), mine = parts.filter(p => !STATE.test(p) && fits(el, p)).sort((a, b) => weight(b) - weight(a))[0];
		if (mine) out.push({ rule, wrap, branch: mine, list: parts.length > 1, layer, spec: weight(mine), n });
	});
	return out.sort((a, b) => b.layer - a.layer || b.spec - a.spec || b.n - a.n);
}

const sides = (text: string) => { const v = split(text, /\s/); return v.length && v.length < 5 ? [v[0], v[1] ?? v[0], v[2] ?? v[0], v[3] ?? v[1] ?? v[0]] : undefined; };
const pair = (text: string) => { const v = split(text, /\s/); return [v[0], v[1] ?? v[0]]; };
/** What a rule says about a property, as written: `text` may be missing when the browser won't say. */
function said(style: CSSStyleDeclaration, prop: string): { as: string; text?: string; box?: string[] } | undefined {
	const side = /^(padding|margin)-(top|right|bottom|left)$/.exec(prop);
	if (side) {
		const [, base, s] = side, i = SIDES.indexOf(s), axis = i % 2 ? "inline" : "block", all = style.getPropertyValue(base), two = style.getPropertyValue(`${base}-${axis}`);
		if (two) return { as: `${base}-${axis}`, text: pair(two)[i === 1 || i === 2 ? 1 : 0], box: pair(two) };
		const box = all ? sides(all) : undefined;
		if (box) return { as: base, text: box[i], box };
	}
	if (prop === "background-color") {
		const back = style.getPropertyValue("background");
		if (back && split(back, /\s/).length === 1) return { as: "background", text: back };
	}
	if (prop === "row-gap" || prop === "column-gap") {
		const gap = style.getPropertyValue("gap");
		if (gap) return { as: "gap", text: pair(gap)[prop === "row-gap" ? 0 : 1], box: pair(gap) };
	}
	const text = style.getPropertyValue(prop);
	if (text) return { as: prop, text };
	for (const p of style) if (p === prop || p.startsWith(prop + "-")) return { as: prop };
}
export function winner(list: Hit[], prop: string) {
	let best: { hit: Hit; as: string; text?: string; box?: string[] } | undefined;
	for (const hit of list) {
		const s = said(hit.rule.style, prop);
		if (!s) continue;
		if (hit.rule.style.getPropertyPriority(s.as)) return { hit, ...s };
		best ??= { hit, ...s };
	}
	return best;
}

const UTILITY = /^\.(?:[\w-]+\\?:)*-?(?:[mp][trblxyse]?|gap|space|[wh]|size|m(?:in|ax)-[wh]|text|font|leading|tracking|bg|border|rounded|shadow|ring|flex|grid|items|justify|content|self|col|row|inset|top|left|right|bottom|z|opacity|block|inline|hidden|relative|absolute|fixed|sticky|uppercase|italic|underline|truncate|transition|duration|ease)(?:-[\w.\\/[\]%#()-]+)?$/;
const utility = (sel: string, rule?: CSSStyleRule) => UTILITY.test(sel) && (!rule || split(rule.style.cssText, /;/).length <= 2);
const esc = (c: string) => "." + CSS.escape(c);
const MAIN = /^(h[1-6]|header|footer|nav|main)$/;
/** A name for the thing this element is an example of: `.card`, or `.card h3`. */
function kind(el: Element, list: Hit[]): string | undefined {
	const tiny = new Set(list.filter(h => utility(h.branch, h.rule)).map(h => h.branch));
	const known = list.find(h => !h.wrap.length && !h.list && !tiny.has(h.branch) && !/^[*:]|\*$/.test(h.branch) && (/[.#[]/.test(h.branch) || MAIN.test(h.branch)));
	if (known) return known.branch;
	const named = (e: Element) => [...e.classList].map(esc).find(c => !tiny.has(c) && !UTILITY.test(c));
	const mine = named(el);
	if (mine) return mine;
	for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
		const n = named(p) ?? (MAIN.test(p.localName) ? p.localName : undefined);
		if (n) return `${n} ${el.localName}`;
	}
}
/** A class that only these elements have, adding one if there isn't one yet. */
function group(els: Element[], least: number): { sel: string; attrs: Attr[] } {
	const same = (sel: string) => { const m = matching(sel); return m.length === els.length && els.every(e => m.includes(e)); };
	const rank = (c: string) => [c, els[0].localName + c, c + c, c + c + c].find(s => weight(s) >= least && same(s)) ?? c;
	for (const c of els[0].classList) if (!UTILITY.test(esc(c)) && same(esc(c))) return { sel: rank(esc(c)), attrs: [] };
	const base = ([...els[0].classList].find(c => !UTILITY.test(esc(c))) ?? els[0].localName).replace(/-\d+$/, ""), text = rules(true).map(r => r.rule.selectorText).join(" ");
	let n = 2;
	while (document.getElementsByClassName(`${base}-${n}`).length || text.includes(`.${base}-${n}`)) n++;
	const c = esc(`${base}-${n}`);
	return { sel: [c, els[0].localName + c, c + c, c + c + c].find(s => weight(s) >= least) ?? c,
		attrs: els.map(e => ({ t: "attr", id: idOf(e), name: "class", value: `${e.getAttribute("class") ?? ""} ${base}-${n}`.trim() })) };
}

const TOKEN = /^var\((--[\w-]+)\)$/;
/** Where a token is set for this element, and how many elements use it. */
export function token(name: string, el: Element, all = rules()) {
	const home = all.findLast(r => r.rule.style.getPropertyValue(name) && el.closest(r.rule.selectorText.replace(/:root/g, "html")));
	if (!home) return;
	const used = all.filter(r => r.rule.cssText.includes(`var(${name}`)), els = new Set(used.flatMap(r => matching(r.rule.selectorText.replace(/::?(before|after|hover|focus|active|focus-visible)/g, ""))));
	return { sel: home.rule.selectorText, wrap: home.wrap, text: home.rule.style.getPropertyValue(name).trim(), rules: used.length, reach: els.size };
}

/** Find what to change. Shared by default; `solo` keeps it to exactly these elements. */
export function aim(els: Element[], prop: string, solo: boolean, known = rules()): Target[] {
	const out: Target[] = [], groups = new Map<string, { t: Target; els: Element[] }>(), alone: Element[] = [];
	let least = 0;
	for (const el of els) {
		const list = hits(el, known), w = winner(list, prop), bare = w && (/\*$/.test(w.hit.branch) || (!/[.#[]/.test(w.hit.branch) && !MAIN.test(w.hit.branch) && !(el === document.body)));
		least = Math.max(least, w?.hit.spec ?? 0);
		// Length tokens that only a few things use are meant to move together. A whole spacing scale isn't.
		const name = w?.text && TOKEN.exec(w.text)?.[1], tok = name && !/color|background/.test(prop) && !/(\d|-(xs|sm|md|lg|xl))$/.test(name) ? token(name, el, known) : undefined;
		let t: Target | undefined;
		if (tok && tok.rules <= 6 && !solo) t = { els: [el], prop, as: name!, sel: tok.sel, wrap: tok.wrap, text: tok.text, token: name!, reach: tok.reach, attrs: [] };
		else if (w && !bare && !w.hit.list && !utility(w.hit.branch, w.hit.rule)) t = { els: [el], prop, as: w.as, sel: w.hit.rule.selectorText, wrap: w.hit.wrap, text: w.text, box: w.box, reach: 0, attrs: [] };
		else {
			let sel = kind(el, list);
			if (sel && weight(sel) < (w?.hit.spec ?? 0)) sel = w!.hit.branch;
			if (sel && !utility(sel) && !(shares && list.some(h => utility(h.branch, h.rule)))) t = { els: [el], prop, as: prop, sel, wrap: [], text: w?.text, reach: 0, attrs: [] };
		}
		if (!t || solo) { alone.push(el); continue; }
		t.reach ||= matching(t.sel).length;
		const key = t.wrap.join() + t.sel, g = groups.get(key);
		if (g) { g.els.push(el); t.els = g.els; } else groups.set(key, { t, els: t.els });
	}
	// Two of four cards picked means those two, not every card.
	for (const { t, els: some } of groups.values()) if (els.length > 1 && !t.token && some.length < t.reach) alone.push(...some); else out.push(t);
	if (shares) {
		for (const t of out) if (!t.token) { const peers = matching(t.sel); t.on = [{ id: idOf(t.els[0]), peers }]; }
		const all = new Set(alone), done = new Set<Element>();
		for (const el of alone) {
			if (done.has(el)) continue;
			// Everything the code makes is picked, or just one thing: change the code. Otherwise only the ones picked.
			const same = shares(el), whole = !solo && (alone.length === 1 || same.every(e => all.has(e))), peers = whole ? same : [el];
			peers.forEach(e => done.add(e));
			out.push({ els: [el], prop, as: prop, sel: "", wrap: [], text: winner(hits(el, known), prop)?.text, reach: peers.length, attrs: [], on: [{ id: idOf(el), peers, ...(!whole && { only: true }) }] });
		}
		return out;
	}
	if (alone.length) {
		const g = group(alone, least), w = winner(hits(alone[0], known), prop);
		out.push({ els: alone, prop, as: prop, sel: g.sel, wrap: [], text: w?.text, reach: alone.length, attrs: g.attrs });
	}
	return out;
}

/** Turn targets and their new values into the fewest declarations, keeping the way the rule was written. */
export function compose(edits: [Target, string][]): (Css | Attr | Style)[] {
	const attrs = new Map<string, Attr>(), out = new Map<string, Css & { on?: Target["on"] }>(), boxes = new Map<string, string[]>();
	for (const [t, value] of edits) {
		for (const a of t.attrs) attrs.set(a.id, a);
		const key = t.on ? t.on.map(o => o.id).join() : t.wrap.join() + t.sel, css = out.get(key) ?? { t: "css", sel: t.sel, wrap: t.wrap, decls: [], on: t.on };
		out.set(key, css);
		let prop = t.as, text = value;
		if (t.box) {
			const box = boxes.get(key + prop) ?? [...t.box], i = SIDES.indexOf(t.prop.split("-").at(-1)!);
			boxes.set(key + prop, box);
			if (box.length === 4) box[i] = value; else box[prop === "gap" ? (t.prop === "row-gap" ? 0 : 1) : i === 1 || i === 2 ? 1 : 0] = value;
			text = short(box);
		}
		css.decls = [...css.decls.filter(d => d[0] !== prop), [prop, text]];
	}
	return [...attrs.values(), ...[...out.values()].flatMap(({ on, ...css }): (Css | Style)[] => on ? on.map((o): Style => ({ t: "style", ...o, css: css.decls.map(d => d.join(": ")).join("; ") })) : [css])];
}
const short = (b: string[]) => b.length === 2 ? (b[0] === b[1] ? b[0] : b.join(" ")) : b[1] !== b[3] ? b.join(" ") : b[0] !== b[2] ? b.slice(0, 3).join(" ") : b[0] !== b[1] ? b.slice(0, 2).join(" ") : b[0];

const trim = (n: number, places: number) => String(+n.toFixed(places));
/** The same value at a new size: `clamp(40px, 5vw, 72px)` stays fluid, `2rem` stays rem. */
export function resize(text: string | undefined, was: number, now: number): string {
	const ratio = now / was;
	if (!text || !Number.isFinite(ratio) || !was || !now || /^-?[\d.]+(px)?$/.test(text) || !/\d(px|rem|em|vw|vh|dvh|svh|ch|%|cqw)/.test(text) || /var\(/.test(text)) return `${trim(now, 1)}px`;
	return text.replace(/(-?\d*\.?\d+)(px|rem|em|vw|vh|dvh|svh|ch|%|cqw)\b|(-?\d*\.?\d+)%/g, (_, n, unit, pc) => pc !== undefined ? trim(pc * ratio, 2) + "%" : trim(n * ratio, unit === "px" ? 1 : unit === "em" || unit === "rem" ? 3 : 2) + unit);
}

// ---- the page's own colors and fonts
const dot = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
dot.canvas.width = dot.canvas.height = 1;
export function rgba(color: string): [number, number, number, number] {
	dot.clearRect(0, 0, 1, 1); dot.fillStyle = "#0000"; dot.fillStyle = color; dot.fillRect(0, 0, 1, 1);
	const [r, g, b, a] = dot.getImageData(0, 0, 1, 1).data;
	return [r, g, b, a];
}
export const hex = (color: string) => { const [r, g, b, a] = rgba(color); return "#" + [r, g, b, ...(a < 255 ? [a] : [])].map(v => v.toString(16).padStart(2, "0")).join(""); };
export type Swatch = { value: string; hex: string; name?: string; uses: number };
export function palette(all = rules()): Swatch[] {
	const seen = new Map<string, Swatch>(), root = getComputedStyle(document.documentElement), tokens = new Set<string>();
	for (const { rule } of all) for (const p of rule.style) if (p.startsWith("--")) tokens.add(p);
	for (const t of tokens) {
		const v = root.getPropertyValue(t).trim();
		if (v && CSS.supports("color", v) && !/^(inherit|initial|unset|currentcolor|transparent)$/i.test(v) && !seen.has(hex(v))) seen.set(hex(v), { value: `var(${t})`, hex: hex(v), name: t.replace(/^--(color-)?/, ""), uses: 0 });
	}
	let n = 0;
	for (const el of document.body.querySelectorAll("*")) {
		if (++n > 1500) break;
		if (el.closest("svg")) continue;
		const s = getComputedStyle(el), painted = [s.backgroundColor, ...([...el.childNodes].some(c => c.nodeType === 3 && c.nodeValue!.trim()) ? [s.color] : []), ...(parseFloat(s.borderTopWidth) ? [s.borderTopColor] : [])];
		for (const c of painted) { if (/, 0\)$/.test(c)) continue; const h = hex(c), was = seen.get(h); if (was) was.uses++; else seen.set(h, { value: h, hex: h, uses: 1 }); }
	}
	const list = [...seen.values()], named = list.filter(s => s.name);
	return [...(named.length > 16 ? named.filter(s => s.uses) : named), ...list.filter(s => !s.name).sort((a, b) => b.uses - a.uses)].slice(0, 24);
}
export function fonts(all = rules()) {
	const out = new Map<string, string>();
	const add = (stack: string, value: string) => { const first = split(stack, /,/)[0]?.replace(/["']/g, ""); if (first && !/^(inherit|initial|unset|var\()/.test(first) && !out.has(first)) out.set(first, value); };
	const root = getComputedStyle(document.documentElement);
	for (const { rule } of all) for (const p of rule.style) if (/^--.*font|^--.*(serif|sans|mono|display|body|heading)/.test(p) && /,/.test(root.getPropertyValue(p))) add(root.getPropertyValue(p), `var(${p})`);
	for (const { rule } of all) { const f = rule.style.fontFamily; if (f) add(f, f); }
	return [...out].map(([name, value]) => ({ name, value }));
}
