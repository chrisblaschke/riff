// Typing straight into the page. The element's own nodes are put back when it ends, so a framework never notices.
import { idOf, name, pick } from "./handles.ts";
import { squash, texts, type Act } from "./local.ts";
import { own } from "./styles.ts";

const bare = new CSSStyleSheet();
bare.replaceSync(`[contenteditable="plaintext-only"]:focus { outline: none !important; } [contenteditable="plaintext-only"], [contenteditable="plaintext-only"] * { cursor: text !important; user-select: text !important; }`);
own.add(bare);
/** Only for finding the letter under the mouse: nothing laid over the words gets in the way. */
const through = new CSSStyleSheet();
through.replaceSync(`* { pointer-events: none !important; } [contenteditable="plaintext-only"], [contenteditable="plaintext-only"] * { pointer-events: auto !important; }`);
type Kept = { node: ChildNode; value: string | null; children: Kept[] };
const keep = (el: Node): Kept[] => [...el.childNodes].map(node => ({ node, value: node.nodeValue, children: keep(node) }));
const restore = (el: Element, kept: Kept[]) => { el.replaceChildren(...kept.map(k => k.node)); for (const k of kept) { if (k.value !== null) k.node.nodeValue = k.value; else if (k.children.length) restore(k.node as Element, k.children); } };
const shape = (el: Element) => [...el.querySelectorAll("*")].map(e => e.localName).join() + texts(el).length;

/** The smallest element around these words that can be edited as a unit. */
export function editable(el: Element | undefined): Element | undefined {
	const inline = (e: Element) => /^inline/.test(getComputedStyle(e).display) && !/^(a|button|label)$/.test(e.localName);
	while (el && inline(el) && el.parentElement && pick(el.parentElement) && texts(el.parentElement).length > 1) el = el.parentElement;
	if (!el || !texts(el).length || el.closest("svg,input,textarea,select")) return;
	return [...el.querySelectorAll("*")].every(e => /^inline|^none|contents/.test(getComputedStyle(e).display) || e.closest("svg") || e.localName === "br") || [...el.childNodes].some(n => n.nodeType === 3 && n.nodeValue!.trim()) ? el : undefined;
}

export class Typing {
	#kept: Kept[]; #before: string[]; #shape: string; #old: string | null; #html: string;
	constructor(readonly el: HTMLElement, at?: { x: number; y: number }) {
		this.#kept = keep(el); this.#before = texts(el).map(n => squash(n.nodeValue!)); this.#shape = shape(el); this.#html = el.innerHTML;
		this.#old = el.getAttribute("contenteditable");
		document.adoptedStyleSheets = [...document.adoptedStyleSheets, bare];
		el.contentEditable = "plaintext-only";
		window.focus(); el.focus({ preventScroll: true });
		const sheets = [...document.adoptedStyleSheets]; document.adoptedStyleSheets = [...sheets, through]; // the browser's own list is live
		const s = getSelection()!, r = at && document.caretRangeFromPoint(at.x, at.y);
		document.adoptedStyleSheets = sheets;
		if (r && el.contains(r.startContainer)) { s.removeAllRanges(); s.addRange(r); s.modify("move", "backward", "word"); s.modify("extend", "forward", "word"); if (/\s$/.test(s.toString())) s.modify("extend", "backward", "character"); }
		else s.selectAllChildren(el);
	}
	/** True when the key belongs to typing. Space on a real button would press it, so type it by hand. */
	key(e: KeyboardEvent) {
		if (e.key === " " && this.el.closest("button,summary")) { e.preventDefault(); if (e.type === "keydown") document.execCommand("insertText", false, " "); }
	}
	/** Ends typing and says what changed, in the edit language. */
	end(save: boolean, owned: boolean): Act[] {
		const el = this.el, now = texts(el), same = shape(el) === this.#shape, acts: Act[] = [], id = idOf(el);
		if (this.#old === null) el.removeAttribute("contenteditable"); else el.setAttribute("contenteditable", this.#old);
		document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== bare);
		getSelection()?.removeAllRanges(); el.blur();
		if (save && el.innerHTML !== this.#html) {
			// Words alone would bring back a styled word or a line break he typed over.
			if (!el.children.length && !this.#kept.some(k => k.node.nodeType === 1) && !/\n/.test(el.textContent!.trim())) { const text = squash(el.textContent ?? ""); if (text !== this.#before.join(" ")) acts.push({ t: "text", id, text }); }
			else if (same) now.forEach((n, i) => { const text = squash(n.nodeValue!); if (text !== this.#before[i]) acts.push({ t: "text", id, old: this.#before[i], text }); });
			else {
				const copy = el.cloneNode(true) as Element;
				for (const e of [copy, ...copy.querySelectorAll("*")]) for (const a of e.getAttributeNames()) if (/^data-(r|riff-same|riff-made|astro-source-(file|loc))$/.test(a)) e.removeAttribute(a);
				for (const n of texts(copy)) if (n.nodeValue!.trim().includes("\n")) { const parts = n.nodeValue!.trim().split("\n"); n.replaceWith(...parts.flatMap((p, i) => i ? [document.createElement("br"), p] : [p])); }
				acts.push({ t: "replace", id, html: copy.outerHTML });
			}
		}
		if (!acts.length || !owned) restore(el, this.#kept);
		return acts;
	}
	get label() { return `Words in ${name(this.el)}`; }
}
