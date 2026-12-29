// Where a dragged element would land: which container, next to what, and where to draw the line.
import { idOf, kids, name, ownText, pick, tint, under, words, ref as refer } from "./handles.ts";
import type { Pos } from "../../server/ops.ts";
export type Drop = { ref: Element; pos: Pos; into: Element; line: { x: number; y: number; w: number; h: number } };

const CLOSED = /^(a|button|p|h[1-6]|img|svg|input|textarea|select|video|canvas|iframe|picture|label|span|em|strong|b|i|small|code|time|hr)$/;
const holds = (el: Element) => !CLOSED.test(el.localName) && !ownText(el);
/** True when children run side by side. */
export function across(el: Element, items = kids(el)) {
	const s = getComputedStyle(el);
	if (/flex/.test(s.display)) return s.flexDirection.startsWith("row");
	if (/grid/.test(s.display) && s.gridTemplateColumns.trim().split(/\s+/).length > 1) return true;
	if (/grid/.test(s.display) || items.length < 2) return false;
	const [a, b] = items.map(i => i.getBoundingClientRect());
	return Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.height, b.height) / 2;
}
const flows = (el: Element) => !/^(absolute|fixed)$/.test(getComputedStyle(el).position);

export function dropAt(x: number, y: number, moving: Element[] = []): Drop | undefined {
	const free = (el: Element) => !moving.some(m => m.contains(el));
	let into: Element | null | undefined;
	for (const el of under(x, y)) if (!tint(el)) { const p = pick(el); if (p && free(p)) { into = p; break; } }
	into ??= document.body;
	// A card dropped on another card goes beside it, not into it.
	const alike = (el: Element) => moving.some(m => m.localName === el.localName && m.classList[0] === el.classList[0]);
	while (into !== document.body && (!holds(into!) || alike(into!))) into = into!.parentElement!;
	// Right at the edge of a box means beside it, not inside it.
	while (into !== document.body) {
		const r: DOMRect = into!.getBoundingClientRect(), up: Element = into!.parentElement!, near = Math.min(8, (across(up) ? r.width : r.height) / 5);
		if (across(up) ? x - r.left < near || r.right - x < near : y - r.top < near || r.bottom - y < near) into = up; else break;
	}
	// Below a column that sits beside another one means the end of that column.
	if (across(into!)) { const under = kids(into!).find(k => { const r = k.getBoundingClientRect(); return free(k) && holds(k) && !alike(k) && kids(k).length > 1 && x > r.left && x < r.right && (y > r.bottom || y < r.top); }); if (under && !across(under)) into = under; }
	const box = into!, list = kids(box).filter(k => free(k) && flows(k)), row = across(box, list), area = box.getBoundingClientRect();
	if (!list.length) return box === document.body ? undefined : { ref: box, pos: "end", into: box, line: { x: area.left + 6, y: area.top + area.height / 2, w: area.width - 12, h: 0 } };
	const far = (r: DOMRect) => Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom));
	const near = list.map(el => ({ el, r: el.getBoundingClientRect() })).sort((a, b) => far(a.r) - far(b.r))[0], i = list.indexOf(near.el);
	const flip = row ? getComputedStyle(box).flexDirection.endsWith("reverse") : getComputedStyle(box).flexDirection === "column-reverse";
	const first = row ? x < near.r.left + near.r.width / 2 : y < near.r.top + near.r.height / 2, pos: Pos = first !== flip ? "before" : "after";
	const next = list[i + (pos === "before" ? -1 : 1)]?.getBoundingClientRect();
	const edge = row ? (first ? near.r.left : near.r.right) : first ? near.r.top : near.r.bottom;
	const other = next && (row ? Math.abs(next.top - near.r.top) < near.r.height ? (first ? next.right : next.left) : undefined : first ? next.bottom : next.top);
	const mid = other !== undefined && Math.abs(other - edge) < 160 ? (edge + other) / 2 : edge + (first ? -4 : 4);
	return { ref: near.el, pos, into: box, line: row ? { x: mid, y: near.r.top, w: 0, h: near.r.height } : { x: near.r.left, y: mid, w: near.r.width, h: 0 } };
}
/** What a photo or clip dropped here would do, as operations with MEDIA for its address: take the place of the picture under the mouse, or go in as something new. */
export function filling(el: Element | undefined, spot: Drop | undefined, clip: boolean): { ops: string; el?: Element } | undefined {
	const only = el && !words(el) ? el.querySelectorAll("img,video") : [], shown = el && /^(img|video)$/.test(el.localName) ? el : only.length === 1 ? only[0] : undefined;
	const tag = (cls = "", alt = "") => { const c = cls ? ` class="${cls.replace(/"/g, "&quot;")}"` : ' style="max-width:100%;height:auto"'; return clip ? `<video src="MEDIA"${c} autoplay muted loop playsinline></video>` : `<img src="MEDIA"${c} alt="${alt}">`; };
	if (shown) {
		const id = idOf(shown), more = shown.closest("picture")?.querySelectorAll("source") ?? [];
		if ((shown.localName === "video") !== clip) return { el: shown, ops: `replace @${idOf(shown.closest("picture") ?? shown)} <<<\n${tag(shown.getAttribute("class") ?? "")}\n>>>` };
		return { el: shown, ops: [`attr @${id} src="MEDIA"`, ...["srcset", "poster"].filter(a => shown.hasAttribute(a)).map(a => `attr @${id} ${a}=none`), ...[...more].map(s => `remove @${idOf(s)}`)].join("\n") };
	}
	// The picture may be the background of what's there. Any tint over it stays.
	const back = el && getComputedStyle(el).backgroundImage;
	if (back && !clip && /url\(/.test(back)) return { el, ops: `style @${idOf(el)} background-image: ${back.replace(/url\("[^"]*"\)/, 'url("MEDIA")')}` };
	return spot && { ops: `insert ${spot.ref === document.body ? "@body" : `@${idOf(spot.ref)}`} ${spot.pos} <<<\n${tag()}\n>>>` };
}
/** A place for something new, with enough about its surroundings to size it. */
export function room(d: Drop) {
	const s = getComputedStyle(d.into), r = d.into.getBoundingClientRect(), list = kids(d.into);
	const lay = /flex/.test(s.display) ? `flex ${s.flexDirection}` : /grid/.test(s.display) ? `grid of ${s.gridTemplateColumns.split(/\s+/).length} columns` : "stacked blocks";
	return `${d.pos === "end" ? "inside" : d.pos} ${refer(d.ref)}, a child of ${d.into === document.body ? "body" : `@${idOf(d.into)} ${name(d.into)}`} (${Math.round(r.width)}px wide, ${lay}, ${list.length} children)`;
}
export const same = (el: Element, d: Drop) => d.ref === el || (d.pos === "before" && d.ref.previousElementSibling === el) || (d.pos === "after" && d.ref.nextElementSibling === el) || (d.pos === "end" && d.ref.lastElementChild === el);
export const say = (d: Drop) => `${d.pos === "end" ? "inside" : d.pos} ${refer(d.ref)}${d.into !== d.ref && d.into !== document.body ? `, in @${idOf(d.into)}` : ""}`;
