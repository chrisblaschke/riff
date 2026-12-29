// The on-page editor: select, drag, type, style, and gestures while talking. It works on any live page through one
// `link`, whether that page is Riff's own iframe or a real site with a content script, and everything it changes goes
// out as the same edit language Astra writes.
import { at, describe, find, idOf, kids, name, ownText, parent, pick, ref, words } from "./handles.ts";
import { bounds, factor, inside, length, percent, read, readAir, type Pt, type Shape } from "./gesture.ts";
import { across, dropAt, filling, room, same, say, type Drop } from "./drop.ts";
import { gain, Lift, play, steady, write, type Act } from "./local.ts";
import { Marks, type Bar, type Rect } from "./marks.ts";
import { parseOps, type Op } from "../../server/ops.ts";
import { aim, compose, fonts, hits, matching, onSite, palette, resize, rgba, rules, token, winner, type Swatch, type Target } from "./styles.ts";
import { Panel, PANEL, type Change, type Look, type Phase } from "./panel.ts";
import { editable, Typing } from "./text.ts";
import { PHONE } from "../phone.ts";

export type Link = {
	send(m: Record<string, unknown>): void;
	/** Set when this is someone's real site: Riff may not touch its elements, so client/site.ts shows the changes. */
	site?: { hold(key: string, ops?: Op[]): void; same(el: Element): Element[]; describe(el: Element): string };
	/** Paint the last confirmed version again (not on a real site). */
	repaint?(): void;
	/** Pixels at the bottom of the window that something else covers. */
	foot?: number;
};
type Key = { key: string; code: string; meta: boolean; shift: boolean; alt: boolean };
type Edit = { key: string; n: number; acts: Act[]; undo: (() => void)[]; done: number; label: string; join: boolean; timer: number };
type Grip = { bar: Bar; cursor: string; props: string[]; axis: "x" | "y" | "xy"; sign: number; zone?: Rect; kind: "size" | "font" | "space" | "gap" };
type Shot = { el: Element; r: DOMRect };

const near = (r: Rect, x: number, y: number, by: number) => x > r.left - by && x < r.left + r.width + by && y > r.top - by && y < r.top + r.height + by;
const calm = matchMedia("(prefers-reduced-motion:reduce)");
const me = Math.random().toString(36).slice(2, 10);

export function startEditor(link: Link) {
	const { site } = link, owned = !site, marks = new Marks(PANEL + PHONE);
	marks.host.style.setProperty("--foot", `${link.foot ?? 0}px`);
	/** `watch`: the Mac app does the listening. The page works as usual, and Riff only notes what the mouse is on. */
	let mode: "point" | "use" | "watch" = "point", picked: string[] = [], over = "", solo = false, mouse: Pt = { x: -1, y: -1, t: 0 };
	let typing: Typing | undefined, press: Press | undefined, grips: Grip[] = [], hot: Grip | undefined;
	let scrolled = 0, added = "", count = 0, wanted: { n: number; after: string[] } | undefined;
	const els = () => picked.map(find).filter(e => e) as Element[];

	// ---- changing the page
	const edits = new Map<string, Edit>();
	if (site) onSite(site.same);
	/** Put it on the page now. Returns how to take it off. */
	const put = (key: string, acts: Act[]) => { if (!site) return acts.map(a => play(a)); site.hold(key, parseOps(write(acts), true).ops); return [() => site.hold(key)]; };
	const about = (e: Element) => describe(e) + (site?.describe(e) ?? "");
	function change(key: string, acts: Act[], { done = false, label = "", join = false } = {}) {
		if (!acts.length) return;
		let e = edits.get(key);
		const fresh = !e;
		if (!e) edits.set(key, e = { key, n: 0, acts, undo: [], done: 0, label, join, timer: 0 });
		e.acts = acts; e.label = label;
		const undo = put(key, acts);
		if (fresh) e.undo = undo;
		const post = () => { clearTimeout(e.timer); e.timer = 0; link.send({ type: "edit", key, text: write(e.acts), done: !!e.done, label: e.label, from: me, n: e.n = ++count, join: e.join }); };
		if (done) { e.done = performance.now(); post(); also(acts); setTimeout(repin, 60); } else e.timer ||= window.setTimeout(post, 120);
		draw();
	}
	function cancel(key: string) {
		const e = edits.get(key);
		if (!e) return;
		clearTimeout(e.timer); edits.delete(key);
		e.undo.reverse().forEach(u => u());
		if (e.n) link.send({ type: "edit", key, text: "", done: true, cancel: true, from: me, n: ++count });
		link.repaint?.();
	}
	/** The server's version is on the page: let go of what it includes, and put the rest back on top. */
	function painted(edited: Record<string, number> = {}, changed = true, writing = false) {
		// What the mouse has drawn so far was about the page as it was. Don't read it against the new one.
		if (changed) { airEnd = performance.now(); if (press?.kind === "stroke" && !press.dial) press.fixed = true; }
		// Something new that landed out of view: bring it in once it's whole.
		const fresh = !writing && added ? find(added) : null;
		if (!writing) added = "";
		if (fresh && Date.now() - scrolled > 1500 && !press) { const r = fresh.getBoundingClientRect(), low = innerHeight - (link.foot ?? 0); if (r.top < 0 || r.bottom > low) scrollBy({ top: r.height > low - 48 ? r.top - 24 : r.top < 0 ? r.top - 24 : r.bottom - low + 24, behavior: calm.matches ? "auto" : "smooth" }); }
		const seen = edited[me] ?? 0;
		settle(seen);
		if (owned) for (const e of edits.values()) e.acts.forEach(a => play(a));
		if (wanted && seen >= wanted.n) { const now = wanted.after.map(id => find(id)?.nextElementSibling).filter(e => e) as Element[]; wanted = undefined; choose(now); }
		if (picked.length && els().length < picked.length) choose(els()); else { draw(); repin(); }
		// The page was drawn under a mouse that was already resting there.
		if (!over && mouse.x >= 0) hoverFrame ||= requestAnimationFrame(hover);
	}
	/** Hand edits up to `n` are in the page for real now. Where Riff doesn't own the page, that's when its previews end. */
	function settle(n: number) {
		for (const e of [...edits.values()]) if (e.done && (e.n <= n || performance.now() - e.done > 8000)) { edits.delete(e.key); if (!owned) e.undo.reverse().forEach(u => u()); }
	}

	let alsoTimer = 0, twins: Element[] = [];
	/** Outline everything else a change reaches, so a shared edit is never a surprise. */
	function also(acts: Act[]) {
		const mine = new Set(els()), found = acts.flatMap(a => a.t === "style" ? a.peers : a.t !== "css" ? [] : a.sel === ":root" ? a.decls.flatMap(([p]) => p.startsWith("--") ? rules().filter(r => r.rule.cssText.includes(`var(${p}`)).flatMap(r => matching(r.rule.selectorText)) : []) : matching(a.sel));
		twins = [...new Set(found)].filter(e => !mine.has(e) && e !== document.body).slice(0, 60);
		clearTimeout(alsoTimer);
		alsoTimer = window.setTimeout(() => { if (!press && !panel.focused) { twins = []; draw(); } }, 1200);
	}

	// ---- selection
	let pinSaid = "", pinTimer = 0, side: "left" | "right" = "right";
	function choose(next: Element[]) {
		const was = picked.join();
		picked = [...new Set(next.map(idOf))].slice(0, 40);
		if (picked.join() !== was) {
			solo = false; twins = []; marks.guide(); fresh();
			const r = els()[0]?.getBoundingClientRect(), wide = 268;
			if (r && picked.length) side = r.left + r.width > innerWidth - wide && r.left > wide ? "left" : "right";
		}
		repin(true); draw(); show();
	}
	/** Tell Astra what's selected, again whenever its size or style changes. */
	function repin(now = false) {
		clearTimeout(pinTimer);
		const say = () => {
			const list = els(), what = list.map((e, i) => i < 3 ? `@${idOf(e)} ${about(e)}` : ref(e)).join("; ");
			if (what === pinSaid) return;
			pinSaid = what;
			if (!list.length) link.send({ type: "pointer", clear: true, id: "" });
			else link.send({ type: "pointer", pinned: true, id: idOf(list[0]), what, name: list.length > 1 ? `these ${list.length}` : words(list[0], 24) ? `“${words(list[0], 24)}”` : name(list[0]) });
		};
		if (now) say(); else pinTimer = window.setTimeout(() => { say(); fresh(); show(); }, 380);
	}

	// ---- the style panel
	let colors: Swatch[] = [], families: { name: string; value: string }[] = [], held: { key: string; targets: Map<string, { t: Target; was: number }[]> } | undefined;
	function fresh() { if (!picked.length) return; const all = rules(); colors = palette(all); families = fonts(all); }
	const columns = (e: Element) => { const s = getComputedStyle(e); return /grid/.test(s.display) && s.gridTemplateColumns !== "none" ? s.gridTemplateColumns.trim().split(/\s+/).length : 1; };
	/** Which property really sets an element's width. */
	const widthProp = (e: Element) => { const s = getComputedStyle(e), cap = parseFloat(s.maxWidth); return !/%/.test(s.maxWidth) && cap && Math.abs(parseFloat(s.width) - cap) < 1.5 ? "max-width" : "width"; };
	const px = (e: Element, prop: string) => { const v = getComputedStyle(e).getPropertyValue(prop); return v === "normal" ? (prop === "line-height" ? parseFloat(getComputedStyle(e).fontSize) * 1.2 : 0) : parseFloat(v) || 0; };
	function reachOf(e: Element) { const t = aim([e], "color", false)[0], c = aim([e], "padding-top", false)[0]; return Math.max(1, Math.min(t?.reach ?? 1, c?.reach ?? 1)); }
	function show() {
		const list = els(), e = list[0];
		if (!e || mode !== "point" || typing) return panel.show();
		const css = getComputedStyle(e), r = e.getBoundingClientRect(), box = kids(e).length > 0 && !ownText(e), n = columns(e);
		panel.show({
			title: list.length > 1 ? `${list.length} things` : name(e), reach: list.length > 1 ? 1 : reachOf(e), solo, count: list.length, words: !!words(e) && e.localName !== "svg", box, fixed: false,
			flow: /flex/.test(css.display) ? css.flexDirection.startsWith("column") ? "column" : "row" : /grid/.test(css.display) ? n > 1 ? "grid" : "column" : "block",
			css, width: r.width, height: r.height, fonts: families, colors, columns: n, owned, side,
		} satisfies Look);
	}
	function targets(key: string, prop: string) {
		if (held?.key !== key) held = { key, targets: new Map() };
		let list = held.targets.get(prop);
		if (!list) {
			const now = els(), real = prop === "width" && now[0] ? widthProp(now[0]) : prop;
			held.targets.set(prop, list = aim(now, real, solo).map(t => ({ t, was: px(t.els[0], real) })));
		}
		return list;
	}
	const acts = (key: string, list: Change[]): Act[] => [...list.flatMap(c => c.font ? [{ t: "font", spec: c.font } as const] : []),
		...compose(list.flatMap(c => targets(key, c.prop).map(({ t, was }): [Target, string] => [t, c.value ?? resize(t.text, was, c.px!)])))];
	const panel: Panel = new Panel(marks.root, {
		change(list, phase) { steady(!phase.done); const a = acts(phase.key, list); change(phase.key, a, phase); if (!phase.done) also(a); else show(); },
		token(prop, value, phase) { const t = token(prop, els()[0] ?? document.body); if (!t) return; const a: Act[] = [{ t: "css", sel: t.sel, wrap: t.wrap, decls: [[prop, value]] }]; change(phase.key, a, phase); if (!phase.done) also(a); else setTimeout(() => { fresh(); show(); }, 60); },
		written: prop => { const e = els()[0]; return e && winner(hits(e), prop)?.text; },
		act: what => ({ parent: () => out(), copy: duplicate, look: copyLook, remove })[what](),
		solo(on) { solo = on; held = undefined; if (!on) { const e = els()[0]; if (e) also(aim([e], "color", false).flatMap((t): Act[] => t.on?.map(o => ({ t: "style", css: "", ...o })) ?? [{ t: "css", sel: t.sel, wrap: [], decls: [] }])); } else twins = []; draw(); show(); },
		folded: on => link.send({ type: "panel", folded: on }),
	});

	// ---- actions
	let clip: { cut: boolean; ids: string[] } | undefined, look: Map<string, { text: string; is: string }> | undefined;
	const flash = (text: string) => { flashed = text; clearTimeout(flashTimer); flashTimer = window.setTimeout(() => { flashed = ""; draw(); }, 1100); draw(); };
	let flashed = "", flashTimer = 0, keys = 0;
	const top = (list: Element[]) => list.filter(e => !list.some(o => o !== e && o.contains(e))).sort((a, b) => a.compareDocumentPosition(b) & 4 ? -1 : 1);
	const label = (what: string, list: Element[]) => `${what} ${list.length > 1 ? `${list.length} things` : name(list[0])}`;
	function duplicate() { copyAfter(top(els()), top(els()).at(-1)); }
	function copyAfter(list: Element[], after?: Element) {
		if (!list.length || !after) return;
		change(`d${++keys}`, [...list].reverse().map(e => ({ t: "copy", id: idOf(e), pos: "after", ref: idOf(after) })), { done: true, label: label("Duplicate", list) });
		wanted = { n: count, after: [idOf(after)] };
	}
	function remove() {
		const list = top(els()); if (!list.length) return;
		change(`x${++keys}`, list.map(e => ({ t: "remove", id: idOf(e) })), { done: true, label: label("Delete", list) });
		choose([]);
	}
	function place(list: Element[], d: Drop, how: string) {
		const box = new Map(list.map(e => [e, e.getBoundingClientRect()]));
		change(`m${++keys}`, list.map((e, i) => ({ t: "move", id: idOf(e), pos: i ? "after" : d.pos, ref: idOf(i ? list[i - 1] : d.ref) })), { done: true, label: label(how, list) });
		return box;
	}
	const LOOK = ["color", "background-color", "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "text-transform", "padding-top", "padding-right", "padding-bottom", "padding-left", "border-radius", "border-width", "border-style", "border-color", "box-shadow", "opacity"];
	function copyLook() {
		const e = els()[0]; if (!e) return;
		const css = getComputedStyle(e), list = hits(e);
		look = new Map(LOOK.map(p => { const w = winner(list, p)?.text, is = css.getPropertyValue(p); return [p, { is, text: w && !/^(inherit|initial|unset|revert)/.test(w) ? w : is }]; }));
		flash("Style copied");
	}
	function pasteLook() {
		const e = els()[0]; if (!e || !look) return;
		const css = getComputedStyle(e), list = [...look].filter(([p, v]) => css.getPropertyValue(p) !== v.is).map(([prop, v]) => ({ prop, value: v.text })), key = `s${++keys}`;
		if (list.length) change(key, acts(key, list), { done: true, label: label("Paste style on", els()) });
		show();
	}
	function out() { const p = els()[0] && parent(els()[0]); choose(p ? [p] : []); }
	function edit(el: Element | undefined, at?: { x: number; y: number }) {
		const e = editable(el);
		if (!(e instanceof HTMLElement)) return false;
		choose([e]); marks.shield.classList.remove("on"); typing = new Typing(e, at); show(); draw();
		return true;
	}
	function stopTyping(save = true) {
		const t = typing; if (!t) return;
		typing = undefined;
		const a = t.end(save, owned);
		marks.shield.classList.toggle("on", mode === "point");
		if (a.length) change(`t${++keys}`, a, { done: true, label: t.label });
		link.repaint?.(); draw(); show();
	}
	const toggle = (prop: string, on: string, off: string, is: (v: string) => boolean) => { const e = els()[0]; if (!e) return; const key = `b${++keys}`; change(key, acts(key, [{ prop, value: is(getComputedStyle(e).getPropertyValue(prop)) ? off : on }]), { done: true, label: prop }); show(); };

	/** Keyboard. True when the editor used the key. */
	function command(k: Key): boolean {
		if (mode !== "point") return false;
		const list = els(), e = list[0], letter = k.meta ? k.code.replace("Key", "").toLowerCase() : "";
		if (k.key === "Escape") { if (press) { endPress(true); return true; } if (typing) { stopTyping(); return true; } if (list.length) { choose([]); return true; } return false; }
		if (!e) return false;
		const beside = (step: 1 | -1) => { const all = kids(e.parentElement!), i = all.indexOf(e); return all[i + step]; };
		if (/^Arrow/.test(k.key) && !k.meta) {
			const back = k.key === "ArrowLeft" || k.key === "ArrowUp";
			if (k.alt) { const n = beside(back ? -1 : 1); if (n) place([e], { ref: n, pos: back ? "before" : "after", into: e.parentElement!, line: { x: 0, y: 0, w: 0, h: 0 } }, "Move"); return true; }
			if (k.key === "ArrowUp") out();
			else { const n = k.key === "ArrowDown" ? kids(e)[0] : beside(back ? -1 : 1); if (n) { choose([n]); reveal(n); } }
			return true;
		}
		if (k.key === "Enter" && !k.meta) { if (!edit(e) && kids(e)[0]) choose([kids(e)[0]]); return true; }
		if (k.key === "Delete" || k.key === "Backspace") { remove(); return true; }
		if (letter === "d") duplicate();
		else if (letter === "c") k.alt ? copyLook() : (clip = { cut: false, ids: picked }, flash("Copied"));
		else if (letter === "x") { clip = { cut: true, ids: picked }; flash("Cut. Paste it somewhere"); }
		else if (letter === "v" && k.alt) pasteLook();
		else if (letter === "v" && clip) { const from = top(clip.ids.map(find).filter(x => x) as Element[]); if (!clip.cut) copyAfter(from, e); else if (from.length && !from.some(f => f.contains(e))) { place(from, { ref: e, pos: "after", into: e.parentElement!, line: { x: 0, y: 0, w: 0, h: 0 } }, "Move"); clip = undefined; } }
		else if (letter === "a") choose(kids(e.parentElement!));
		else if (letter === "b") toggle("font-weight", "700", "400", v => +v >= 600);
		else if (letter === "i") toggle("font-style", "italic", "normal", v => v === "italic");
		else return false;
		return true;
	}
	const reveal = (el: Element) => { const r = el.getBoundingClientRect(); if (r.bottom < 40 || r.top > innerHeight - 40 - (link.foot ?? 0)) el.scrollIntoView({ block: "center", behavior: calm.matches ? "auto" : "smooth" }); };

	// ---- handles
	function gripsFor(el: Element): Grip[] {
		const r = el.getBoundingClientRect(), s = getComputedStyle(el), out: Grip[] = [], solid = /^(img|svg|video|canvas|input|textarea|select|iframe)$/.test(el.localName);
		if (s.display === "inline" && !solid || r.width < 4 || r.height < 4) return out;
		const mx = r.left + r.width / 2, my = r.top + r.height / 2, close = near(r, mouse.x, mouse.y, 44) || !!press;
		const bar = (kind: Bar["kind"], x: number, y: number, w: number, h: number): Bar => ({ kind, left: x - w / 2, top: y - h / 2, width: w, height: h });
		const plain = rgba(s.backgroundColor)[3] < 8 && !parseFloat(s.borderTopWidth), type = ownText(el) && plain && !solid;
		out.push({ bar: bar("size", r.right, r.bottom, 9, 9), cursor: "nwse-resize", props: type ? ["font-size"] : solid || s.aspectRatio !== "auto" ? ["width"] : ["width", "height"], axis: "xy", sign: 1, kind: type ? "font" : "size" });
		out.push({ bar: bar("size", r.right, my, 6, Math.min(18, r.height / 2)), cursor: "ew-resize", props: ["width"], axis: "x", sign: 1, kind: "size" });
		out.push({ bar: bar("size", mx, r.bottom, Math.min(18, r.width / 2), 6), cursor: "ns-resize", props: ["height"], axis: "y", sign: 1, kind: "size" });
		if (!close) return out;
		const p = (side: string) => parseFloat(s.getPropertyValue(side)) || 0, long = (n: number) => Math.min(20, n / 3);
		if (!solid) {
			const t = p("padding-top"), b = p("padding-bottom"), l = p("padding-left"), q = p("padding-right"), in_ = (v: number) => Math.max(v / 2, 11);
			if (t + b + 14 < r.height || t > 9) {
				out.push({ bar: bar("space", mx, r.top + in_(t), long(r.width), 3), cursor: "ns-resize", props: ["padding-top"], axis: "y", sign: 1, kind: "space", zone: { left: r.left, top: r.top, width: r.width, height: t } });
				out.push({ bar: bar("space", mx, r.bottom - Math.max(b / 2, 13), long(r.width), 3), cursor: "ns-resize", props: ["padding-bottom"], axis: "y", sign: -1, kind: "space", zone: { left: r.left, top: r.bottom - b, width: r.width, height: b } });
			}
			if (r.width > 60) {
				out.push({ bar: bar("space", r.left + in_(l), my, 3, long(r.height)), cursor: "ew-resize", props: ["padding-left"], axis: "x", sign: 1, kind: "space", zone: { left: r.left, top: r.top, width: l, height: r.height } });
				out.push({ bar: bar("space", r.right - Math.max(q / 2, 13), my, 3, long(r.height)), cursor: "ew-resize", props: ["padding-right"], axis: "x", sign: -1, kind: "space", zone: { left: r.right - q, top: r.top, width: q, height: r.height } });
			}
		}
		const mt = p("margin-top"), mb = p("margin-bottom"), row = el.parentElement && across(el.parentElement), beyond = (m: number) => Math.max(m / 2, 12);
		out.push({ bar: bar("space", mx, r.top - beyond(mt), 14, 3), cursor: "ns-resize", props: ["margin-top"], axis: "y", sign: -1, kind: "space", zone: { left: r.left, top: r.top - Math.max(0, mt), width: r.width, height: Math.max(0, mt) } });
		out.push({ bar: bar("space", mx, r.bottom + beyond(mb), 14, 3), cursor: "ns-resize", props: ["margin-bottom"], axis: "y", sign: 1, kind: "space", zone: { left: r.left, top: r.bottom, width: r.width, height: Math.max(0, mb) } });
		if (row) {
			const ml = p("margin-left"), mr = p("margin-right");
			out.push({ bar: bar("space", r.left - beyond(ml), my, 3, 14), cursor: "ew-resize", props: ["margin-left"], axis: "x", sign: -1, kind: "space", zone: { left: r.left - Math.max(0, ml), top: r.top, width: Math.max(0, ml), height: r.height } });
			out.push({ bar: bar("space", r.right + beyond(mr), my, 3, 14), cursor: "ew-resize", props: ["margin-right"], axis: "x", sign: 1, kind: "space", zone: { left: r.right, top: r.top, width: Math.max(0, mr), height: r.height } });
		}
		if (/flex|grid/.test(s.display)) {
			const boxes = kids(el).slice(0, 16).map(k => k.getBoundingClientRect()), cg = parseFloat(s.columnGap) || 0, rg = parseFloat(s.rowGap) || 0;
			for (const a of boxes) {
				const right = boxes.filter(b => b.left >= a.right - 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 4).sort((x, y) => x.left - y.left)[0];
				if (right && Math.abs(right.left - a.right - cg) < 2) out.push({ bar: bar("space", (a.right + right.left) / 2, (Math.max(a.top, right.top) + Math.min(a.bottom, right.bottom)) / 2, 3, 14), cursor: "ew-resize", props: ["column-gap"], axis: "x", sign: 1, kind: "gap", zone: { left: a.right, top: Math.min(a.top, right.top), width: right.left - a.right, height: Math.max(a.bottom, right.bottom) - Math.min(a.top, right.top) } });
				const below = boxes.filter(b => b.top >= a.bottom - 1 && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 4).sort((x, y) => x.top - y.top)[0];
				if (below && Math.abs(below.top - a.bottom - rg) < 2) out.push({ bar: bar("space", (Math.max(a.left, below.left) + Math.min(a.right, below.right)) / 2, (a.bottom + below.top) / 2, 14, 3), cursor: "ns-resize", props: ["row-gap"], axis: "y", sign: 1, kind: "gap", zone: { left: a.left, top: a.bottom, width: a.width, height: below.top - a.bottom } });
			}
		}
		// A side with nothing there yet only offers a handle once you're next to it, so small things stay readable.
		return out.filter(g => g.kind !== "space" || g === hot || press?.grip?.props.join() === g.props.join() || px(el, g.props[0]) !== 0 || near(g.bar, mouse.x, mouse.y, 16));
	}
	const gripAt = (x: number, y: number) => grips.filter(g => near(g.bar, x, y, g.kind === "size" || g.kind === "font" ? 6 : 5)).sort((a, b) => Number(b.axis === "xy") - Number(a.axis === "xy") || Math.hypot(a.bar.left + a.bar.width / 2 - x, a.bar.top + a.bar.height / 2 - y) - Math.hypot(b.bar.left + b.bar.width / 2 - x, b.bar.top + b.bar.height / 2 - y))[0];
	const said = (g: Grip) => g.props.map(p => p.replace("font-size", "text").replace("-", " ")).join(" × ");

	// ---- drawing
	const rect = (e: Element): Rect => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, width: r.width, height: r.height }; };
	let drawn = "", looping = false, live = "";
	function draw() {
		if (!looping && (picked.length || over)) { looping = true; requestAnimationFrame(loop); }
		paintMarks();
	}
	/** Things move on their own (fonts load, sections ease), so keep the outlines on them. */
	function loop() {
		looping = false;
		if (mode !== "point" || !(picked.length || over)) return;
		looping = true; requestAnimationFrame(loop);
		const now = [...picked, over].map(id => { const e = find(id); if (!e) return ""; const r = e.getBoundingClientRect(); return `${r.left},${r.top},${r.width},${r.height}`; }).join("|");
		if (now !== drawn) { drawn = now; paintMarks(); }
	}
	let followed: (el: Element | null) => void = () => {};
	function paintMarks() {
		followed(mode === "point" ? find(picked[0] ?? over) ?? null : null);
		const on = mode === "point", list = on ? els() : [], h = on && over && !picked.includes(over) && !press && !typing ? find(over) : null, one = list.length === 1 && !typing ? list[0] : undefined, moving = press?.kind === "move" || press?.kind === "stroke";
		marks.boxes("hover", h ? [rect(h)] : []);
		marks.boxes("pick", list.map(rect));
		const seen = list.some(e => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; });
		panel.el.classList.toggle("away", moving || !seen);
		marks.boxes("also", on ? twins.filter(e => e.isConnected).map(rect) : []);
		grips = one && !moving ? gripsFor(one) : [];
		if (press?.kind === "grip") { const g = press.grip!; hot = grips.find(x => x.props.join() === g.props.join() && x.kind === g.kind) ?? hot; }
		else hot = grips.length && !press ? gripAt(mouse.x, mouse.y) : undefined;
		marks.bars(grips.map(g => ({ ...g.bar, hot: g === hot })));
		marks.boxes("zone", hot?.zone && hot.zone.width > 0 && hot.zone.height > 0 ? grips.filter(g => g.props.join() === hot!.props.join() && g.kind === hot!.kind).map(g => g.zone!) : []);
		const r = list[0]?.getBoundingClientRect();
		if (live) marks.tag(live, mouse.x + 14, mouse.y + 16);
		else if (flashed && r) marks.tag(flashed, r.left - 1, r.top - 26);
		else if (hot && one) { const v = hot.props.map(p => Math.round(p === "width" ? r.width : p === "height" ? r.height : px(one, p))).join(" × "); marks.tag(`${said(hot)} ${v}`, mouse.x + 14, mouse.y + 16); }
		else if (r && !typing && !moving) marks.tag(list.length > 1 ? `${list.length} selected` : name(list[0]), r.left - 1, r.top < 28 ? r.top + 4 : r.top - 24);
		else marks.tag("");
		const cursor = !on ? "" : hot ? hot.cursor : press?.kind === "move" ? "grabbing" : list.some(e => near(rect(e), mouse.x, mouse.y, 0)) ? "grab" : "";
		if (marks.shield.style.cursor !== cursor) marks.shield.style.cursor = cursor;
	}

	// ---- talking
	let hearing = false, heardAt = -1e9, gestures = 0, saidAt = 0, sayTimer = 0;
	const trail: Pt[] = [];
	const talking = () => hearing || performance.now() - heardAt < 1500;
	/** A short, timed description for Astra. Sent a few times while the gesture is still going, then once at the end. */
	function tell(id: string, from: number, what: string, going: boolean, to = performance.now()) {
		clearTimeout(sayTimer);
		const post = () => { saidAt = performance.now(); link.send({ type: "gesture", id, what, from: Math.round(saidAt - from), to: Math.round(going ? 0 : saidAt - to), live: going }); };
		const wait = going ? 150 - (performance.now() - saidAt) : 0;
		if (wait > 0) sayTimer = window.setTimeout(post, wait); else post();
	}
	const names = (list: Element[]) => list.slice(0, 10).map((e, i) => list.length < 3 ? `@${idOf(e)} ${about(e)}` : i ? ref(e) : ref(e) + (parent(e) ? ` in @${idOf(parent(e)!)}` : "")).join("; ") + (list.length > 10 ? `; and ${list.length - 10} more` : "");

	/** What's on screen, measured once per gesture. */
	function shots(): Shot[] {
		const out: Shot[] = [];
		for (const el of document.body.querySelectorAll("*")) {
			if (pick(el) !== el || (owned && !el.hasAttribute("data-r"))) continue;
			const r = el.getBoundingClientRect();
			if (r.width >= 3 && r.height >= 3 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) out.push({ el, r });
			if (out.length > 3000) break;
		}
		return out;
	}
	const wrapper = (el: Element) => { const s = getComputedStyle(el); return !ownText(el) && el.localName !== "svg" && rgba(s.backgroundColor)[3] < 8 && s.backgroundImage === "none" && !parseFloat(s.borderTopWidth) && !parseFloat(s.borderBottomWidth) && s.boxShadow === "none"; };
	/** The things someone means by surrounding them: mostly inside, as whole things rather than their parts. */
	function within(all: Shot[], has: (x: number, y: number) => boolean): Element[] {
		const got = new Set(all.filter(({ r }) => { let n = 0; for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) if (has(r.left + r.width * (i + .5) / 5, r.top + r.height * (j + .5) / 5)) n++; return n >= 15; }).map(s => s.el));
		// Part of a big container isn't the container: most of what's in it has to be in too.
		for (const el of [...got].reverse()) { const k = kids(el); if (k.length > 1 && k.filter(c => got.has(c)).length < k.length * .6) got.delete(el); }
		const open = (el: Element): Element[] => { const k = kids(el); return k.length && wrapper(el) && !/^(li|article|a|button|figure)$/.test(el.localName) && k.every(c => got.has(c)) ? k.flatMap(open) : [el]; };
		return [...got].filter(e => { for (let p = e.parentElement; p; p = p.parentElement) if (got.has(p)) return false; return true; }).flatMap(open).slice(0, 40);
	}
	function scrubbed(all: Shot[], path: Pt[]): Element[] {
		const b = bounds(path), whole = within(all, (x, y) => x > b.left - 8 && x < b.right + 8 && y > b.top - 14 && y < b.bottom + 14);
		if (whole.length) return whole;
		let best: Element | undefined, most = 0;
		for (const { el, r } of all) {
			if (kids(el).length && !ownText(el)) continue;
			const n = path.filter(p => p.x > r.left && p.x < r.right && p.y > r.top && p.y < r.bottom).length;
			if (n >= most && n > path.length * .3) { best = el; most = n; }
		}
		return best ? [best] : [];
	}
	function mean(shape: Shape, path: Pt[], all: Shot[]): Element[] {
		if (shape.kind === "loop") { const got = within(all, (x, y) => inside(shape.hull, x, y)); if (got.length) return got; const b = bounds(shape.hull), el = at((b.left + b.right) / 2, (b.top + b.bottom) / 2); return el && el.getBoundingClientRect().width < b.width * 2.5 ? [el] : []; }
		if (shape.kind === "scribble") return scrubbed(all, path);
		if (shape.kind === "box") { const b = bounds([path[0], path.at(-1)!]); return within(all, (x, y) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom); }
		return [];
	}
	const surrounds = (path: Pt[]) => { const b = bounds(path), d = b.width > 40 && b.height > 24 && dropAt((b.left + b.right) / 2, (b.top + b.bottom) / 2); return d ? `DREW A SPOT ${Math.round(b.width)}x${Math.round(b.height)}px. New things go ${room(d)}` : ""; };
	/** Loops and scribbles made without the button, only while words are being heard. */
	let airEnd = 0, airId = "", airSaid = "", airTimer = 0;
	function air(until = trail.length) {
		const from = Math.max(airEnd, hearingFrom - 2600), part = trail.slice(0, until).filter(p => p.t >= from), got = readAir(part);
		if (!got) return false;
		const path = part.slice(got.from), found = mean(got.shape, path, shots());
		if (!found.length || found.some(e => e.getBoundingClientRect().width > innerWidth * .95 && e.getBoundingClientRect().height > innerHeight * .8)) return false;
		const key = got.shape.kind + found.map(idOf).join();
		if (key !== airSaid || path[0].t - airEnd > 2500) airId = `g${me}${++gestures}`;
		airSaid = key; airEnd = path.at(-1)!.t;
		tell(airId, path[0].t, `${got.shape.kind === "loop" ? "CIRCLED" : "SCRIBBLED OVER"} ${names(found)}${got.shape.kind === "loop" ? ". " + surrounds(path) : ""}`, false, airEnd);
		marks.ink(path, got.shape.kind === "loop" ? "closed" : "scrub");
		marks.boxes("near", found.map(rect));
		clearTimeout(airTimer);
		airTimer = window.setTimeout(() => { marks.fade(); marks.boxes("near", []); }, 1400);
		return true;
	}

	// ---- mouse
	type Press = { kind: "wait" | "grip" | "move" | "stroke"; at: Pt; el?: Element; path: Pt[]; key: string; shift: boolean; grip?: Grip; run?: (dx: number, dy: number, e: Mods) => void; lifts?: Lift[]; drop?: Drop; shape?: Shape; found?: Element[]; shots?: Shot[]; said?: string; fixed?: boolean; dial?: { acts: (k: number) => Act[]; from: number; key: string } };
	type Mods = { shiftKey: boolean; altKey: boolean };
	let hearingFrom = 0, scrolling = 0, lastTap = { t: 0, x: 0, y: 0 };

	function grab(g: Grip, el: Element) {
		const key = `h${++keys}`, s = getComputedStyle(el), r = el.getBoundingClientRect();
		steady(true);
		const prop = (p: string) => p === "width" ? widthProp(el) : p;
		const start = new Map<string, { t: Target[]; was: number }>(), of = (p: string) => { let v = start.get(p); if (!v) start.set(p, v = { t: aim([el], prop(p), solo), was: parseFloat(s.getPropertyValue(prop(p))) || 0 }); return v; };
		const make = (list: [string, number][]) => compose(list.flatMap(([p, v]) => of(p).t.map((t): [Target, string] => [t, resize(t.text, of(p).was, v)])));
		const peers = kids(el.parentElement ?? el).filter(k => k !== el).map(k => k.getBoundingClientRect());
		const ease = new Map(g.kind === "size" ? g.props.map(p => { const was = parseFloat(s.getPropertyValue(prop(p))) || 0; const by = gain(v => make([[p, v]]), was, () => { const b = el.getBoundingClientRect(); return p === "width" ? b.right : b.bottom; }, a => put("gauge", a)); return [p, by > .2 && by < .9 ? by : 1] as const; }) : []);
		return { key, run: (dx: number, dy: number, e: Mods) => {
			let list: [string, number][];
			if (g.kind === "font") { const was = of("font-size").was; list = [["font-size", Math.max(6, Math.round(was * Math.max(.15, 1 + (Math.abs(dx / r.width) > Math.abs(dy / r.height) ? dx / r.width : dy / r.height))))]]; }
			else list = g.props.map(p => {
				const d = g.kind === "size" ? (p === "width" ? dx : dy) / ease.get(p)! : (g.axis === "x" ? dx : dy) * g.sign;
				let v = of(p).was + d;
				if (e.shiftKey && !e.altKey) v = Math.round(v / 8) * 8;
				else if (g.kind === "size") { const twin = peers.map(b => p === "width" ? b.width : b.height).find(w => Math.abs(w - (p === "width" ? r.width : r.height) - d) < 4); if (twin) v = of(p).was + twin - (p === "width" ? r.width : r.height); }
				return [p, Math.max(p.startsWith("margin") ? -400 : g.kind === "size" ? 4 : 0, Math.round(v))];
			});
			// Alt changes the opposite side too, Alt and Shift every side.
			if (g.kind === "space" && e.altKey) { const [p, v] = list[0], [base, side] = p.split("-"), other = { top: "bottom", bottom: "top", left: "right", right: "left" }[side]!; list = (e.shiftKey ? ["top", "right", "bottom", "left"] : [side, other]).map(x => [`${base}-${x}`, v]); }
			const a = make(list), t = of(list[0][0]).t[0];
			change(key, a, { label: said(g) }); also(a);
			live = `${said(g)} ${list.length > 1 && g.kind !== "size" ? list[0][1] : list.map(l => l[1]).join(" × ")}\t${t.token ? t.token.replace(/^--/, "") + " " : ""}${t.reach > 1 ? `in ${t.reach} places` : ""}`;
			draw(); show();
		} };
	}

	function begin(e: PointerEvent) {
		const x = e.clientX, y = e.clientY, g = gripAt(x, y), pt = { x, y, t: performance.now() }, list = els();
		window.focus();
		if (panel.focused) panel.focused.blur();
		twins = []; marks.guide(); marks.ink([]); marks.boxes("near", []); clearTimeout(airTimer);
		const el = at(x, y);
		press = { kind: "wait", at: pt, el, path: [pt], key: "", shift: e.shiftKey };
		if (g && list.length === 1) { const { key, run } = grab(g, list[0]); Object.assign(press, { kind: "grip", grip: g, key, run }); }
	}
	function drag(e: Mods, x: number, y: number) {
		const p = press!, dx = x - p.at.x, dy = y - p.at.y, now = performance.now();
		p.path.push({ x, y, t: now });
		if (p.kind === "wait") {
			if (Math.hypot(dx, dy) < 5) return;
			const mine = els().find(s => p.el && s.contains(p.el));
			if (mine && !p.shift) lift(p); else { p.kind = "stroke"; p.shots = shots(); p.key = `g${me}${++gestures}`; }
		}
		if (p.kind === "grip") p.run!(dx, dy, e);
		else if (p.kind === "move") {
			// Straight sideways while talking is an amount ("bigger"), not a move.
			if (talking() && Math.abs(dx) > 24 && Math.abs(dy) < Math.abs(dx) * .18 && !p.run) { p.lifts!.forEach(l => l.down()); p.lifts = undefined; p.drop = undefined; marks.drop(); p.kind = "stroke"; p.shots = shots(); p.key = `g${me}${++gestures}`; return stroke(p); }
			if (p.run) p.run(dx, dy, e);
			else {
				p.lifts!.forEach(l => l.to(dx, dy));
				p.drop = dropAt(x, y, p.lifts!.map(l => l.el));
				marks.drop(p.drop && !p.lifts!.some(l => same(l.el, p.drop!)) ? p.drop.line : undefined);
				if (!scrolling) edgeScroll();
				live = p.lifts!.length > 1 ? `${p.lifts!.length} things` : ""; draw();
			}
		} else if (p.kind === "stroke") stroke(p);
	}
	function lift(p: Press) {
		const list = top(els()), one = list[0];
		p.kind = "move";
		if (list.length === 1 && /absolute|fixed/.test(getComputedStyle(one).position)) {
			// Placed by coordinates, so dragging changes those.
			const all = hits(one), css = getComputedStyle(one), key = p.key = `h${++keys}`, use = (["left", "right"] as const).find(s => winner(all, s)) ?? "left", vert = (["top", "bottom"] as const).find(s => winner(all, s)) ?? "top";
			steady(true);
			const ends = [use, vert].map(s => ({ t: aim([one], s, solo), was: parseFloat(css.getPropertyValue(s)) || 0, s }));
			p.run = (dx, dy) => { const to = ends.map(z => Math.round(z.was + (z.s === "left" ? dx : z.s === "right" ? -dx : z.s === "top" ? dy : -dy))); change(key, compose(ends.flatMap((z, i) => z.t.map((t): [Target, string] => [t, resize(t.text, z.was, to[i])]))), { label: "Position" }); live = `${to[0]}, ${to[1]}`; draw(); };
			return;
		}
		p.lifts = list.map(e => new Lift(e));
	}
	function edgeScroll() {
		scrolling = requestAnimationFrame(() => {
			scrolling = 0;
			if (press?.kind !== "move") return;
			const foot = innerHeight - (link.foot ?? 0), by = mouse.y < 48 ? mouse.y - 48 : mouse.y > foot - 48 ? mouse.y - foot + 48 : 0;
			if (by) { const was = scrollY; scrollBy(0, by / 3); press.at.y -= scrollY - was; if (scrollY !== was) { drag({ shiftKey: false, altKey: false }, mouse.x, mouse.y); } }
		});
	}
	const amount = (p: Press) => { const a = p.path[0], b = p.path.at(-1)!; return (p.shape?.kind === "line" ? p.shape.dir === "h" : Math.abs(b.x - a.x) > Math.abs(b.y - a.y)) ? b.x - a.x : a.y - b.y; };
	/** Read the stroke afresh on every move, so what it means is visible before the button is up. */
	function stroke(p: Press) {
		const still = p.shape && (p.dial || p.fixed), shape = p.shape = still ? p.shape! : read(p.path), d = amount(p);
		const found = p.found = still ? p.found ?? [] : mean(shape, p.path, p.shots!);
		const b = bounds([p.path[0], p.path.at(-1)!]);
		marks.ink(p.path, shape.kind === "loop" ? "closed" : shape.kind === "scribble" ? "scrub" : shape.kind === "box" ? "faint" : "");
		marks.boxes("area", shape.kind === "box" && Math.min(b.width, b.height) > 12 ? [b] : []);
		marks.boxes("near", found.map(rect));
		if (shape.kind === "line") marks.guide(shape.dir, shape.at); else marks.guide();
		live = p.dial ? "" : shape.kind === "line" && talking() ? percent(d) : found.length > 1 ? `${found.length}` : "";
		if (p.dial) { const a = p.dial.acts(factor(d - p.dial.from)); change(p.dial.key, a, { label: "Amount", join: true }); const c = a[0], e = c?.t === "css" ? subject(c.sel) : undefined; live = c?.t === "css" ? `${c.decls[0][0].replace(/^--/, "").replaceAll("-", " ")} ${e && !c.decls[0][0].startsWith("--") ? Math.round(px(e, c.decls[0][0]) * 10) / 10 : c.decls[0][1]}` : ""; marks.guide(); }
		// Said as "put it here", this is where it would go.
		else marks.drop(shape.kind === "box" && talking() && found.length < 2 && p.el ? dropAt(p.path.at(-1)!.x, p.path.at(-1)!.y, [p.el])?.line : undefined);
		if (!p.fixed) p.said = story(p);
		if (talking()) tell(p.key, p.at.t, p.said!, true);
		draw();
	}
	/** One line of plain facts about a stroke. Astra has the words; this has the where. */
	function story(p: Press): string {
		const s = p.shape!, a = p.path[0], b = p.path.at(-1)!, start = p.el ? ref(p.el) : "empty space", found = p.found ?? [];
		const space = surrounds(s.kind === "box" ? [a, b] : p.path);
		if (s.kind === "scribble") return found.length ? `SCRIBBLED OVER ${names(found)}` : "";
		if (s.kind === "loop") return [found.length ? `CIRCLED ${names(found)}` : "", space].filter(Boolean).join(". ");
		const spot = dropAt(b.x, b.y, p.el ? [p.el] : []), to = spot ? say(spot) : "empty space";
		if (s.kind === "line") {
			const d = amount(p), h = s.dir === "h", c = bounds(p.path), way = h ? (b.x > a.x ? "right" : "left") : b.y > a.y ? "down" : "up";
			const things = (picked.length ? els() : p.shots!.filter(({ el, r }) => (!kids(el).length || ownText(el)) && (h ? r.right > c.left && r.left < c.right && Math.abs((r.top + r.bottom) / 2 - s.at) < 240 : r.bottom > c.top && r.top < c.bottom && Math.abs((r.left + r.right) / 2 - s.at) < 340)).map(x => x.el)).slice(0, 8);
			const spots = things.map(e => { const r = e.getBoundingClientRect(); return `${ref(e)} ${h ? `top ${Math.round(r.top)} bottom ${Math.round(r.bottom)}` : `left ${Math.round(r.left)} right ${Math.round(r.right)}`}`; }).join("; ");
			return `LINE drawn ${way} ${Math.round(Math.abs(d))}px at ${h ? "y" : "x"}=${Math.round(s.at)}, starting on ${start}. As a line: ${picked.length ? "selected" : "nearby"} things are ${spots || "none"}. As an amount: DRAGGED ${way}, ${percent(d)}. As a move: ends ${to}`;
		}
		return `${found.length ? `BOXED ${names(found)}. ` : ""}${space ? space + ". " : ""}DRAGGED from ${start} to ${to}`;
	}

	function endPress(abort = false) {
		const p = press!, e = edits.get(p.key);
		press = undefined; live = ""; marks.drop(); marks.boxes("area", []); steady(false);
		// A click that happened to land on a handle is still a click.
		if (p.kind === "grip" && length(p.path) < 4) { cancel(p.key); p.kind = "wait"; p.run = undefined; }
		if (p.kind === "grip" || p.run) { if (abort) cancel(p.key); else if (e) { change(p.key, e.acts, { done: true, label: e.label }); } show(); }
		else if (p.kind === "move") {
			const list = p.lifts!.map(l => l.el), from = new Map(list.map(x => [x, x.getBoundingClientRect()]));
			p.lifts!.forEach(l => l.down());
			if (!abort && p.drop && !list.some(x => same(x, p.drop!))) {
				place(list, p.drop, "Move");
			}
			if (owned && !calm.matches) for (const x of list) { const a = from.get(x)!, b = x.getBoundingClientRect(); x.animate([{ translate: `${a.left - b.left}px ${a.top - b.top}px`, opacity: .8 }, { translate: "0 0", opacity: 1 }], { duration: 190, easing: "cubic-bezier(.2,.9,.25,1)" }); }
		} else if (p.kind === "stroke") {
			if (p.dial) { const d = edits.get(p.dial.key); if (abort) cancel(p.dial.key); else if (d) change(d.key, d.acts, { done: true, label: "Amount", join: true }); }
			const found = p.found ?? [], shape = p.shape!;
			marks.fade(); marks.boxes("near", []);
			if (abort) { marks.guide(); link.send({ type: "gesture", id: p.key, what: "", from: 0, to: 0, live: false }); }
			else {
				tell(p.key, p.at.t, p.said ?? story(p), false);
				if (shape.kind !== "line" && !p.fixed && (found.length || !talking())) choose(p.shift ? [...els(), ...found] : found);
			}
		} else if (!abort && p.kind === "wait") {
			const now = performance.now(), twice = now - lastTap.t < 420 && Math.hypot(p.at.x - lastTap.x, p.at.y - lastTap.y) < 6;
			lastTap = { t: twice ? 0 : now, x: p.at.x, y: p.at.y };
			if (twice && !p.shift && edit(p.el, p.at)) return;
			if (p.shift && p.el) { const id = idOf(p.el), list = els(); choose(picked.includes(id) ? list.filter(x => x !== p.el) : [...list.filter(x => !x.contains(p.el!) && !p.el!.contains(x)), p.el]); }
			else choose(p.el ? [p.el] : []);
		}
		draw();
	}

	/** The style panel, or one of Riff's questions. */
	const inPanel = (e: MouseEvent) => { const hit = e.target === marks.host ? marks.root.elementFromPoint(e.clientX, e.clientY) : null; return !!hit && ((!panel.el.hidden && panel.el.contains(hit)) || !!hit.closest(".ask,.phone")); };
	const swallow = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };
	let panelPress = false;
	const listen = (types: string[], run: (e: any) => void) => { for (const t of types) addEventListener(t, run, { capture: true, passive: false }); };
	listen(["pointerdown", "pointerup", "pointercancel", "mousedown", "mouseup", "click", "dblclick", "auxclick", "dragstart"], (e: PointerEvent) => {
		if (mode !== "point") return;
		if (typing && e.target instanceof Node && typing.el.contains(e.target)) { e.stopImmediatePropagation(); if (e.type === "click" || e.type === "dragstart") e.preventDefault(); return; }
		// Whoever got the button down gets the rest of that click, wherever it ends.
		if (e.type === "pointerdown") panelPress = inPanel(e);
		if (panelPress) return;
		swallow(e);
		if (!e.isTrusted) return;
		if (e.type === "pointerdown" && e.button === 0) { if (typing) stopTyping(); mouse = { x: e.clientX, y: e.clientY, t: performance.now() }; begin(e); draw(); }
		else if (e.type === "pointerup" && press) endPress();
		else if (e.type === "pointercancel" && press) endPress(true);
	});
	// A photo or clip from his computer, dropped on the page or pasted over what's selected.
	const media = (list: Iterable<File> = []) => [...list].filter(f => /^(image|video)\//.test(f.type) || /\.(heic|mov)$/i.test(f.name));
	const bring = (files: File[], el: Element | undefined, spot: Drop | undefined) => files.reverse().forEach((file, i) => {
		const clip = /^video|\.mov$/i.test(file.type || file.name), to = filling(i < files.length - 1 ? undefined : el, spot, clip) ?? filling(el, spot, clip);
		if (to) link.send({ type: "file", key: `f${me}${++keys}`, file, ops: to.ops });
	});
	const fileField = (e: Event) => mode === "use" || !!(e.target as Element).closest?.("input[type=file]");
	const over_ = (e: DragEvent) => { const el = at(e.clientX, e.clientY), spot = dropAt(e.clientX, e.clientY) ?? { ref: document.body, pos: "end" as const, into: document.body, line: { x: 0, y: 0, w: innerWidth, h: 0 } }; return { el, spot, to: filling(el, spot, [...e.dataTransfer!.items].some(i => i.type.startsWith("video/"))) }; };
	listen(["dragover", "drop"], (e: DragEvent) => {
		if (!e.isTrusted || !e.dataTransfer?.types.includes("Files") || fileField(e)) return;
		const { el, spot, to } = over_(e), done = e.type === "drop";
		swallow(e); e.dataTransfer.dropEffect = "copy";
		marks.boxes("near", !done && to?.el ? [rect(to.el)] : []); marks.drop(!done && !to?.el ? spot?.line : undefined);
		if (done) bring(media(e.dataTransfer.files), el, spot);
	});
	listen(["dragleave"], (e: DragEvent) => { if (!e.relatedTarget) { marks.boxes("near", []); marks.drop(); } });
	addEventListener("paste", (e: ClipboardEvent) => {
		const files = media(e.clipboardData?.files), el = els()[0];
		if (!files.length || !el || mode !== "point" || typing || panel.focused) return;
		swallow(e); bring(files, el, { ref: el, pos: "after", into: el.parentElement!, line: { x: 0, y: 0, w: 0, h: 0 } });
	}, true);
	let hoverFrame = 0, hereSaid = "", hereTimer = 0;
	listen(["pointermove", "mousemove"], (e: PointerEvent) => {
		if (mode === "watch" && e.isTrusted && e.type === "pointermove") { mouse = { x: e.clientX, y: e.clientY, t: performance.now() }; hoverFrame ||= requestAnimationFrame(hover); }
		if (mode !== "point" || (panelPress && e.buttons) || !e.isTrusted) return;
		if (typing && !press) return;
		if (!press && inPanel(e)) { if (mouse.x >= 0) { over = ""; mouse = { x: -1, y: -1, t: 0 }; draw(); } return; }
		e.stopImmediatePropagation();
		if (e.type !== "pointermove") return;
		mouse = { x: e.clientX, y: e.clientY, t: performance.now() };
		// The button came up somewhere this window couldn't see.
		if (press && !e.buttons) { endPress(); return; }
		if (press) return drag(e, e.clientX, e.clientY);
		trail.push(mouse);
		while (trail.length && mouse.t - trail[0].t > 3500) trail.shift();
		if (hearing) marks.tail(trail.filter(p => mouse.t - p.t < 380));
		if (hearing || performance.now() - heardAt < 700) air();
		hoverFrame ||= requestAnimationFrame(hover);
	});
	function hover() {
		hoverFrame = 0;
		if (press || typing || mode === "use") return;
		const el = at(mouse.x, mouse.y), id = el ? idOf(el) : "";
		// "Here" is a gap between things as often as it's a thing, so say which gap too.
		const gap = el && (id !== over || talking()) ? dropAt(mouse.x, mouse.y) : undefined, here = gap ? `${gap.pos} ${idOf(gap.ref)}` : "";
		clearTimeout(hereTimer);
		if (id === over && gap && here !== hereSaid) hereTimer = window.setTimeout(() => { hereSaid = here; link.send({ type: "pointer", id, what: `${name(el!)}. "Here" for something new: ${room(gap)}` }); }, 110);
		if (id !== over) { if (el) link.send({ type: "pointer", id, what: `${about(el)}${gap ? `. "Here" for something new: ${room(gap)}` : ""}` }); over = id; hereSaid = here; }
		draw();
	}
	addEventListener("pointerout", (e: PointerEvent) => { if (e.isTrusted && !e.relatedTarget && !press) { clearTimeout(hereTimer); if (over) link.send({ type: "pointer", out: true, id: "" }); over = ""; mouse = { x: -1, y: -1, t: 0 }; marks.tail([]); draw(); } }, true);
	addEventListener("scroll", () => { if (mode === "watch" && mouse.x >= 0) hoverFrame ||= requestAnimationFrame(hover); if (mode !== "point") return; if (!press) hoverFrame ||= requestAnimationFrame(hover); marks.guide(); paintMarks(); }, { passive: true, capture: true });
	addEventListener("resize", () => { draw(); show(); });
	for (const t of ["wheel", "touchmove"]) addEventListener(t, () => scrolled = Date.now(), { passive: true, capture: true });
	// The shield is over the page, so pass the wheel on to whatever scrolls underneath.
	marks.shield.addEventListener("wheel", e => {
		for (let el: Element | null | undefined = at(e.clientX, e.clientY); el && el !== document.body; el = el.parentElement) {
			const s = getComputedStyle(el), y = /auto|scroll/.test(s.overflowY) && el.scrollHeight > el.clientHeight, x = /auto|scroll/.test(s.overflowX) && el.scrollWidth > el.clientWidth;
			const before = el.scrollTop + el.scrollLeft;
			if (y && e.deltaY) el.scrollTop += e.deltaY; else if (x && e.deltaX) el.scrollLeft += e.deltaX; else continue;
			if (el.scrollTop + el.scrollLeft !== before) { e.preventDefault(); return; }
		}
	}, { passive: false });
	for (const t of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "keydown", "keyup", "input", "change", "wheel", "focusin", "focusout"]) marks.host.addEventListener(t, e => e.stopPropagation());

	// ---- keyboard
	for (const type of ["keydown", "keyup"] as const) addEventListener(type, (e: KeyboardEvent) => {
		if (!e.isTrusted || e.isComposing || mode === "watch") return;
		const down = type === "keydown", k: Key = { key: e.key, code: e.code, meta: e.metaKey || e.ctrlKey, shift: e.shiftKey, alt: e.altKey };
		if (typing) {
			e.stopImmediatePropagation();
			if (down && (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey))) { e.preventDefault(); stopTyping(); } else typing.key(e);
			return;
		}
		if (panel.focused) return;
		const field = (e.target as Element).closest?.("input,textarea,select,[contenteditable]");
		if (field && mode === "use") return;
		if (down && (e.key !== "Escape" || press) && command(k)) return swallow(e);
		if (e.code === "Space" || e.key === "Escape" || (k.meta && e.key.toLowerCase() === "z") || e.key === "/" || e.key === "\\") swallow(e);
		// While pointing, the site's own one-key shortcuts stay quiet. Browser shortcuts still work.
		else if (mode === "point" && !k.meta && e.key !== "Tab" && !/^F\d/.test(e.key)) e.stopImmediatePropagation();
		link.send({ type: "key", down, repeat: e.repeat, ...k });
	}, true);

	// ---- from the studio
	/** The element a CSS rule is about: prefer one on screen. */
	function subject(selector: string): Element | undefined {
		const prop = /^:root (--[\w-]+)$/.exec(selector)?.[1];
		if (prop) selector = rules().find(r => r.rule.selectorText !== ":root" && r.rule.cssText.includes(`var(${prop}`))?.rule.selectorText ?? "";
		const all = matching(selector.replace(/^@media[^)]*\)\s*/, "").replace(/::?(hover|focus|focus-visible|active|before|after|first-letter|marker|placeholder)\b/g, ""));
		return all.find(e => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width; }) ?? all[0];
	}
	const locate = (where: string) => where[0] === "@" && !where.startsWith("@media") ? find(where.slice(1)) : subject(where);
	/** Bring what's changing into view, unless they're scrolling or a whole page is being built. */
	function unhide(where: string, still = false) {
		const el = locate(where);
		if (!el || el === document.body || press) return;
		if (!still && Date.now() - scrolled > 1500) reveal(el);
	}
	/** Astra answered while the mouse is still down: from here the drag sets the number directly. */
	function takeOver(list: any[]) {
		const p = press;
		if (p?.kind !== "stroke" || p.shape?.kind !== "line" || p.dial) return;
		const one = /^@\d/, css = list.filter(c => c.to && (c.target[0] !== "@" || /^@media/.test(c.target) || (site && one.test(c.target)))).filter(c => /^-?[\d.]+(px|rem|em|vw|vh|%)$|^(clamp|min|max|calc)\(/.test(c.to));
		if (!css.length) return;
		p.dial = { key: `a${++keys}`, from: amount(p), acts: k => css.map((c): Act => {
			const at = /^(@\w+ [^]*?\)) ([^)]*)$/.exec(c.target), size = parseFloat(c.to), to = /^-?[\d.]+px$/.test(c.to) ? `${Math.round(size * k * 10) / 10}px` : resize(c.to, 1, k);
			if (site && one.test(c.target)) return { t: "style", id: c.target.slice(1), css: `${c.prop}: ${to}`, only: c.only, peers: [] };
			return { t: "css", sel: at ? at[2] : c.target, wrap: at ? [at[1]] : [], decls: [[c.prop, to]] };
		}) };
		steady(true);
	}
	function setMode(next: "point" | "use" | "watch") {
		if (typing) stopTyping();
		if (press) endPress(true);
		mode = next; marks.shield.classList.toggle("on", mode === "point"); marks.tail([]);
		if (mode !== "point") { over = ""; choose([]); }
		draw(); show();
		if (mode === "watch" && mouse.x >= 0) hoverFrame ||= requestAnimationFrame(hover); // say what it's on already
	}
	setMode(site ? "watch" : "point");
	return {
		/** Where to draw anything else that belongs on top of the page. */
		root: marks.root, locate,
		/** Called with what "this" is, whenever that changes or moves. */
		follow(run: (el: Element | null) => void) { followed = run; },
		/** True while something here is ahead of the server, so its changes shouldn't be eased in. */
		get busy() { return !!press || [...edits.values()].some(e => !e.done) || edits.size > 0; },
		get typing() { return !!typing; },
		painted, settle,
		/** The mouse is on something else of Riff's now. */
		left() { over = ""; mouse = { x: -1, y: -1, t: 0 }; draw(); },
		/** Let go of hand edits this version has. */
		arrived(edited: Record<string, number> = {}) { settle(edited[me] ?? 0); },
		/** Riff may have missed or forgotten what they're pointing at: it just connected, or they were in another tab. */
		resay() { pinSaid = ""; if (els().length) repin(true); over = ""; if (mouse.x >= 0) hoverFrame ||= requestAnimationFrame(hover); },
		receive(m: any, still = false) {
			if (m.type === "mode") setMode(m.mode);
			else if (m.type === "aim") unhide("@" + m.id, still);
			else if (m.type === "changes") {
				takeOver(m.changes);
				added = m.changes.findLast((c: any) => c.prop === "added" && c.target[0] === "@")?.target.slice(1) ?? added;
				const c = m.changes.findLast((c: any) => c.prop !== "page");
				if (c) unhide(c.target === ":root" ? `:root ${c.prop}` : c.target, still);
			}
			else if (m.type === "hearing") { if (m.on && !hearing) {
				hearingFrom = performance.now();
				// People often draw first and speak as they finish, so look back over the last moment too.
				for (let i = 12; i < trail.length; i += 3) if (hearingFrom - trail[i].t < 1500 && !press && air(i + 1)) break;
			} if (hearing && !m.on) heardAt = performance.now(); hearing = m.on; if (!m.on) marks.tail([]); }
			else if (m.type === "press") command(m);
			else if (m.type === "unpin") choose([]);
			else if (m.type === "folded") { panel.fold(!!m.folded); show(); }
			else if (m.type === "settled") settle(m.n ?? Infinity);
		},
	};
}
