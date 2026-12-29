// How the editor names live elements. Pages Riff made carry data-r already; anywhere else the name is kept here, in
// memory, so nothing is ever written onto a page someone's framework owns.
const names = new WeakMap<Element, string>(), live = new Map<string, WeakRef<Element>>();
let count = 0;
const NOT = "html,body,head,head *,script,style,link,meta,template,noscript,br,riff-marks,riff-bar";

export function find(id: string): Element | null {
	const known = live.get(id)?.deref();
	return known?.isConnected ? known : document.querySelector(`[data-r="${CSS.escape(id)}"]`);
}
export function idOf(el: Element) {
	let id = el.getAttribute("data-r") ?? names.get(el);
	if (!id) { names.set(el, id = `h${++count}`); live.set(id, new WeakRef(el)); }
	return id;
}
/** The nearest element someone could mean: shapes inside an icon count as the icon. */
export function pick(el: Element | null | undefined): Element | undefined {
	for (let svg = el?.closest("svg"); svg; svg = svg.parentElement?.closest("svg")) el = svg;
	while (el && el.matches(NOT)) el = el.parentElement;
	return el && !el.matches(NOT) ? el : undefined;
}
/** What can be seen at a point, front first. A site can lay something invisible over the whole page. */
export const under = (x: number, y: number) => document.elementsFromPoint(x, y).filter(el => !el.localName.startsWith("riff-") && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
/** An empty layer that only tints what's behind it. */
export const tint = (el: Element) => { const s = getComputedStyle(el); return !el.childNodes.length && /^(div|span|i)$/.test(el.localName) && /absolute|fixed/.test(s.position) && /^rgba\(.*, 0\)$|\/ 0\)$/.test(s.backgroundColor) && !/url\(/.test(s.backgroundImage); };
export const at = (x: number, y: number) => { const all = under(x, y), top = all[0], behind = top && tint(top) ? all.find(el => !tint(el)) : undefined; return pick(behind && !behind.contains(top) ? behind : top); };
export const parent = (el: Element) => pick(el.parentElement);
export const kids = (el: Element) => el.localName === "svg" ? [] : [...el.children].filter(c => pick(c) === c && c.getClientRects().length);

const word = (el: Element) => (typeof el.className === "string" ? el.className : el.getAttribute("class") ?? "").trim().split(/\s+/)[0];
export const name = (el: Element) => el.localName + (word(el) ? "." + word(el) : "");
export const words = (el: Element, max = 40) => { const s = (el.textContent ?? "").replace(/\s+/g, " ").trim(); return s.length > max ? s.slice(0, max - 1) + "…" : s; };
export const ref = (el: Element) => `@${idOf(el)} ${name(el)}${words(el) ? ` "${words(el, 32)}"` : ""}`;
export const ownText = (el: Element) => [...el.childNodes].some(n => n.nodeType === 3 && n.nodeValue!.trim());

export function describe(el: Element) {
	const s = getComputedStyle(el), r = el.getBoundingClientRect(), up: string[] = [];
	for (let p = parent(el); p && up.length < 3; p = parent(p)) up.push(`${name(p)}@${idOf(p)}`);
	return `${name(el)}${words(el) ? ` "${words(el, 60)}"` : ""} in ${up.join(" < ") || "body"}. Now: ${Math.round(r.width)}x${Math.round(r.height)}px, font ${s.fontSize}/${s.lineHeight} ${s.fontWeight}, color ${s.color}, background ${s.backgroundColor}, padding ${s.padding}, margin ${s.margin}, radius ${s.borderRadius}`;
}
