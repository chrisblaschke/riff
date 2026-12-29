// Shows a hand edit on the page in the same frame, before anyone else has heard of it, and can take it back exactly.
// Stylesheet rules are changed in place, so the cascade gives the same answer the server's version will. On a
// real site client/site.ts does this instead.
import { find } from "./handles.ts";
import { own, rules, type Attr, type Css, type Style } from "./styles.ts";
import type { Op } from "../../server/ops.ts";

export type Act = Css | Attr | Style | Extract<Op, { t: "text" | "move" | "remove" | "copy" | "replace" | "font" }>;
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ");

export function write(acts: Act[]) {
	return acts.map(a => {
		if (a.t === "css") return `css ${a.wrap.map(w => w + " { ").join("")}${a.sel} { ${a.decls.map(([p, v]) => `${p}: ${oneLine(v)}`).join("; ")} }${" }".repeat(a.wrap.length)}`;
		if (a.t === "style") return `style @${a.id} ${a.only ? "only " : ""}${oneLine(a.css)}`;
		if (a.t === "attr") return `attr @${a.id} ${a.name}="${oneLine(a.value)}"`;
		if (a.t === "text") return `text @${a.id} ${a.old === undefined ? "" : `"${oneLine(a.old)}" => `}"${oneLine(a.text)}"`;
		if (a.t === "move" || a.t === "copy") return `${a.t} @${a.id} ${a.pos} @${a.ref}`;
		if (a.t === "remove") return `remove @${a.id}`;
		if (a.t === "replace") return `replace @${a.id} <<<\n${a.html}\n>>>`;
		return `font ${a.spec}`;
	}).join("\n") + "\n";
}

const flat = (s: string) => s.replace(/\s+/g, " ").replace(/\s*([,>+~:()])\s*/g, "$1");
/** Match by text, not by object: the stylesheet is rebuilt whenever the server's version arrives. */
function ruleFor(css: Css): CSSStyleRule | undefined {
	return rules().findLast(r => flat(r.rule.selectorText) === flat(css.sel) && flat(r.wrap.join()) === flat(css.wrap.join()))?.rule;
}
function addRule(css: Css): { rule?: CSSStyleRule; undo: () => void } {
	const sheet = [...document.styleSheets].findLast(s => { try { return !own.has(s) && !s.disabled && (s.cssRules, true); } catch { return false; } });
	const at = sheet ?? spare(), i = at.insertRule(css.wrap.map(w => w + "{").join("") + css.sel + "{}" + "}".repeat(css.wrap.length), at.cssRules.length);
	const added = at.cssRules[i];
	return { rule: ruleFor(css), undo: () => { const n = [...at.cssRules].indexOf(added); if (n >= 0) at.deleteRule(n); } };
}
let extra: CSSStyleSheet | undefined;
function spare() {
	if (!extra) { extra = new CSSStyleSheet(); document.adoptedStyleSheets = [...document.adoptedStyleSheets, extra]; }
	return extra;
}

/** Carries an element with the pointer without touching its style attribute. */
export class Lift {
	#a: Animation;
	constructor(readonly el: Element) { this.#a = el.animate([{}, {}], { duration: 1, fill: "both" }); this.#a.pause(); }
	to(x: number, y: number) { const f = { translate: `${x}px ${y}px`, opacity: .8 }; (this.#a.effect as KeyframeEffect).setKeyframes([f, f]); }
	down() { this.#a.cancel(); }
}

/** Returns how to undo it. */
export function play(act: Act): () => void {
	if (act.t === "css") {
		let rule = ruleFor(act), drop = () => {};
		if (!rule) ({ rule, undo: drop } = addRule(act));
		if (!rule) return drop;
		const style = rule.style, before = style.cssText;
		for (const [p, v] of act.decls) { const loud = /\s*!important$/.test(v); const old = style.getPropertyPriority(p); style.setProperty(p, v.replace(/\s*!important$/, ""), loud || old ? "important" : ""); }
		return () => { style.cssText = before; drop(); };
	}
	if (act.t === "font" || act.t === "style") return () => {};
	const el = find(act.id);
	if (!el) return () => {};
	if (act.t === "attr") {
		const old = el.getAttribute(act.name);
		el.setAttribute(act.name, act.value);
		return () => old === null ? el.removeAttribute(act.name) : el.setAttribute(act.name, old);
	}
	if (act.t === "remove") {
		const up = el.parentNode, next = el.nextSibling;
		el.remove();
		return () => up?.insertBefore(el, next);
	}
	if (act.t === "text") {
		const nodes = texts(el).filter(n => act.old === undefined || squash(n.nodeValue!) === act.old), n = nodes[0];
		if (!n) { if (act.old === undefined) el.textContent = act.text; return () => {}; }
		const old = n.nodeValue!;
		n.nodeValue = /^\s*/.exec(old)![0] + act.text + /\s*$/.exec(old)![0];
		return () => n.nodeValue = old;
	}
	if (act.t === "replace") {
		const next = new DOMParser().parseFromString(act.html, "text/html").body.firstElementChild, old = el.innerHTML;
		if (!next || next.innerHTML === old.replace(/ data-r="[^"]*"/g, "")) return () => {};
		el.innerHTML = next.innerHTML;
		return () => el.innerHTML = old;
	}
	const ref = find(act.ref);
	if (!ref) return () => {};
	const up = el.parentNode, next = el.nextSibling, node = act.t === "copy" ? el.cloneNode(true) as Element : el;
	if (act.t === "copy") node.removeAttribute("id");
	if (act.t === "copy") for (const e of [node, ...node.querySelectorAll("[data-r]")]) e.removeAttribute("data-r");
	if (act.pos === "before") ref.before(node); else if (act.pos === "after") ref.after(node); else if (act.pos === "start") ref.prepend(node); else ref.append(node);
	return () => act.t === "copy" ? node.remove() : void up?.insertBefore(el, next);
}
export const squash = (s: string) => s.replace(/\s+/g, " ").trim();
export function texts(el: Element) {
	const out: Text[] = [], w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	while (w.nextNode()) if (w.currentNode.nodeValue!.trim()) out.push(w.currentNode as Text);
	return out;
}

const still = new CSSStyleSheet();
still.replaceSync("*, *::before, *::after { transition: none !important; }");
own.add(still);
/** While a value follows the mouse, the page's own transitions would make it lag. */
export function steady(on: boolean) {
	const rest = document.adoptedStyleSheets.filter(s => s !== still);
	document.adoptedStyleSheets = on ? [...rest, still] : rest;
}
/** How far something moves on screen per pixel of the value, so a handle stays under the pointer in centered layouts. */
export function gain(acts: (px: number) => Act[], from: number, measure: () => number, show: (acts: Act[]) => (() => void)[]) {
	const start = measure(), undo = show(acts(from + 20)), moved = (measure() - start) / 20;
	undo.reverse().forEach(u => u());
	return moved;
}
