// The style panel for what's selected. It only shows values and reports changes; index.ts decides which CSS they land in.
import { hex, type Swatch } from "./styles.ts";

export const PANEL = `
.panel { --ink: #1b1a18; --soft: #6b675f; --line: #1b1a1822; --sheet: #f4f1ea; --field: #1b1a180d; --live: #ff5a36;
	position: fixed; top: 12px; right: calc(12px + var(--beside, 0px)); width: 236px; max-height: calc(100vh - 24px - var(--foot, 0px)); overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; pointer-events: auto; cursor: default; user-select: none;
	font: 12px/1.35 "Avenir Next", Avenir, "Segoe UI", system-ui, sans-serif; color: var(--ink); background: var(--sheet); border-radius: 14px; box-shadow: 0 0 0 1px #0001, 0 12px 40px #0003; color-scheme: light; }
@media (prefers-color-scheme: dark) { .panel { --ink: #ece8df; --soft: #98938a; --line: #ece8df22; --sheet: #1e1c19; --field: #ece8df12; color-scheme: dark; } }
.panel { transition: opacity .12s; } .panel.away { opacity: 0; pointer-events: none; }
.panel.left { right: auto; left: 12px; }
.panel[hidden], .panel [hidden] { display: none !important; }
.panel button, .panel input, .panel select { font: inherit; color: inherit; border: 0; background: none; margin: 0; }
.panel :focus-visible { outline: 2px solid var(--live); outline-offset: 0; }
.panel header { position: sticky; top: 0; z-index: 1; background: var(--sheet); padding: 10px 8px 6px 12px; display: grid; grid-template-columns: 1fr auto; gap: 6px; align-items: center; }
.panel header { cursor: grab; touch-action: none; }
.panel h2 { margin: 0; font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.panel .do { display: flex; }
.panel .do button { width: 26px; height: 26px; padding: 5px; border-radius: 7px; cursor: pointer; }
.panel .do button:hover { background: var(--line); }
.panel svg { display: block; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
.panel .seg { display: flex; gap: 2px; background: var(--field); border-radius: 7px; padding: 2px; }
.panel .seg button { flex: 1; height: 22px; padding: 0 6px; border-radius: 5px; color: var(--soft); cursor: pointer; display: grid; place-items: center; white-space: nowrap; }
.panel .seg button[aria-pressed=true] { background: var(--sheet); color: var(--ink); box-shadow: 0 1px 2px #0002; }
.panel .scope { grid-column: 1 / -1; }
.panel section { padding: 8px 12px 10px; border-top: 1px solid var(--line); display: grid; gap: 6px; }
.panel .row { display: grid; grid-template-columns: 62px 1fr; align-items: center; gap: 6px; min-height: 26px; }
.panel .row > span, .panel .cell > span { color: var(--soft); }
.panel .scrub { cursor: ew-resize; touch-action: none; }
.panel .two { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.panel .cell { display: grid; grid-template-columns: auto 1fr; align-items: center; background: var(--field); border-radius: 7px; height: 26px; padding-left: 7px; }
.panel .cell input { width: 100%; min-width: 0; height: 26px; padding: 0 7px; text-align: right; border-radius: 7px; font-variant-numeric: tabular-nums; }
.panel .four { display: grid; grid-template-columns: repeat(4, 1fr); gap: 2px; background: var(--field); border-radius: 7px; }
.panel .four input { width: 100%; min-width: 0; height: 26px; text-align: center; padding: 0; border-radius: 7px; font-variant-numeric: tabular-nums; }
.panel select { width: 100%; height: 26px; padding: 0 4px; border-radius: 7px; background: var(--field); }
.panel option { background: var(--sheet); color: var(--ink); }
.panel .color { display: grid; grid-template-columns: 18px 1fr; gap: 7px; align-items: center; height: 26px; padding: 0 7px 0 5px; border-radius: 7px; background: var(--field); cursor: pointer; text-align: left; width: 100%; }
.panel .color > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.panel .chip { width: 18px; height: 18px; border-radius: 5px; box-shadow: inset 0 0 0 1px #8886; background-image: linear-gradient(var(--c), var(--c)), conic-gradient(#ccc 25%, #fff 0 50%, #ccc 0 75%, #fff 0); background-size: auto, 8px 8px; }
.panel .pots { display: grid; grid-template-columns: repeat(8, 1fr); gap: 5px; padding: 2px 0; }
.panel .pots button { aspect-ratio: 1; width: 100%; height: auto; border-radius: 6px; padding: 0; cursor: pointer; }
.panel .pots button[aria-pressed=true] { outline: 2px solid var(--live); outline-offset: 1px; }
.panel .mix { display: grid; grid-template-columns: 30px 1fr; gap: 6px; }
.panel .mix input[type=color] { width: 30px; height: 26px; padding: 0; border-radius: 7px; cursor: pointer; }
.panel .mix input[type=text] { height: 26px; padding: 0 7px; border-radius: 7px; background: var(--field); min-width: 0; font-variant-numeric: tabular-nums; }
.panel .all { display: flex; gap: 6px; align-items: center; color: var(--soft); }
.panel .all input { accent-color: var(--live); }
`;
const ICON = { up: "M8 12.5V4M4.5 7.5 8 4l3.5 3.5", copy: "M5.5 5.5h7v7h-7zM3.5 10.5h-1v-8h8v1", brush: "M9.5 2.5l4 4-5 5-4-4zM4.5 7.5l-2 2 4 4 2-2", bin: "M3 4.5h10M6.5 4.5v-2h3v2M4.5 4.5l.5 9h6l.5-9", fold: "M4.5 6.5 8 10l3.5-3.5",
	row: "M2.5 8h10M9.5 5l3 3-3 3", column: "M8 2.5v10M5 9.5l3 3 3-3", grid: "M3 3h4v4H3zM9 3h4v4H9zM3 9h4v4H3zM9 9h4v4H9z", left: "M3 4h10M3 8h6M3 12h8", center: "M3 4h10M5 8h6M4 12h8", right: "M3 4h10M7 8h6M5 12h8" };
type Icon = keyof typeof ICON;

export type Look = {
	title: string; reach: number; solo: boolean; count: number; words: boolean; box: boolean; flow: "row" | "column" | "grid" | "block"; fixed: boolean;
	css: CSSStyleDeclaration; width: number; height: number; fonts: { name: string; value: string }[]; colors: Swatch[]; columns: number; owned: boolean; side: "left" | "right";
};
export type Change = { prop: string; value?: string; px?: number; font?: string };
export type Phase = { key: string; done: boolean; label: string };
export type Api = {
	change(edits: Change[], phase: Phase): void;
	token(name: string, value: string, phase: Phase): void;
	written(prop: string): string | undefined;
	act(what: "parent" | "copy" | "look" | "remove"): void;
	solo(on: boolean): void;
	folded(on: boolean): void;
};
const GOOGLE = ["Inter", "DM Sans", "Instrument Sans", "Space Grotesk", "Manrope", "Fraunces", "Newsreader", "Playfair Display", "Instrument Serif", "Libre Baskerville", "JetBrains Mono"];
const SHADOWS: Record<string, string> = { None: "none", Soft: "0 2px 8px #0000001a", Medium: "0 6px 20px #00000026", Strong: "0 14px 44px #0000003d" };
let gestures = 0;

export class Panel {
	readonly el = document.createElement("div"); folded = false;
	#show: ((l: Look) => void)[] = []; #body: HTMLElement; #look?: Look; #open = "";
	constructor(root: ShadowRoot, readonly api: Api) {
		this.el.className = "panel"; this.el.hidden = true; this.el.setAttribute("role", "region"); this.el.setAttribute("aria-label", "Style");
		root.append(this.el);
		const head = this.#add("header", this.el), title = this.#add("h2", head), tools = this.#add("div", head, "do"), scope = this.#seg(head, [["all", "All"], ["one", "Only this"]], v => api.solo(v === "one"));
		scope.el.classList.add("scope");
		this.#tool(tools, "up", "Select what contains this (Esc)", () => api.act("parent"));
		this.#tool(tools, "copy", "Duplicate (⌘D)", () => api.act("copy"));
		this.#tool(tools, "brush", "Copy style (⌥⌘C), then ⌥⌘V to paste it", () => api.act("look"));
		this.#tool(tools, "bin", "Delete (⌫)", () => api.act("remove"));
		const fold = this.#tool(tools, "fold", "Fold the panel", () => { this.fold(!this.folded); api.folded(this.folded); });
		this.#body = this.#add("div", this.el);
		// Drag it by its top when it's in the way.
		head.addEventListener("pointerdown", e => {
			if ((e.target as Element).closest("button")) return;
			e.preventDefault(); head.setPointerCapture(e.pointerId);
			const r = this.el.getBoundingClientRect(), move = (m: PointerEvent) => { this.el.style.left = Math.max(0, Math.min(innerWidth - r.width, r.left + m.clientX - e.clientX)) + "px"; this.el.style.top = Math.max(0, Math.min(innerHeight - 60, r.top + m.clientY - e.clientY)) + "px"; this.el.style.right = "auto"; };
			head.addEventListener("pointermove", move);
			head.addEventListener("lostpointercapture", () => head.removeEventListener("pointermove", move), { once: true });
		});
		// Clicking a control mustn't take the keyboard away: Space still means talk.
		this.el.addEventListener("pointerdown", e => { if ((e.target as Element).closest("button")) e.preventDefault(); });
		this.el.addEventListener("mousedown", e => { if ((e.target as Element).closest("button")) e.preventDefault(); });
		this.#show.push(l => {
			title.textContent = title.title = l.title;
			scope.el.hidden = !l.solo && l.reach < 2;
			scope.name("all", l.solo ? "All like it" : `All ${l.reach}`); scope.name("one", l.count > 1 ? `Only these ${l.count}` : "Only this"); scope.set(l.solo ? "one" : "all");
			fold.setAttribute("aria-expanded", String(!this.folded));
			this.el.classList.toggle("left", l.side === "left");
		});

		const type = this.#section(l => l.words);
		const font = this.#select(type, "Font", l => [...l.fonts.map(f => [f.value, f.name]), ...(l.owned ? GOOGLE.filter(g => !l.fonts.some(f => f.name === g)).map(g => [`+${g}`, `${g} (new)`]) : [])],
			l => { const first = l.css.fontFamily.split(",")[0].replace(/["']/g, "").trim(); return l.fonts.find(f => f.name === first)?.value ?? first; },
			v => v[0] === "+" ? [{ prop: "font-family", value: `"${v.slice(1)}", ${/Serif|Fraunces|Newsreader|Playfair|Baskerville/.test(v) ? "serif" : /Mono/.test(v) ? "monospace" : "sans-serif"}`, font: `${v.slice(1)}:wght@400;700` }] : [{ prop: "font-family", value: v }]);
		font.id = "font";
		const t2 = this.#add("div", type, "two");
		this.#number(t2, "Size", ["font-size"], l => parseFloat(l.css.fontSize), { min: 1 });
		this.#select(t2, "", () => ["300", "400", "500", "600", "700", "800", "900"].map(w => [w, w]), l => l.css.fontWeight, v => [{ prop: "font-weight", value: v }], "Weight");
		this.#number(t2, "Line", ["line-height"], l => l.css.lineHeight === "normal" ? 1.2 : Math.round(parseFloat(l.css.lineHeight) / parseFloat(l.css.fontSize) * 100) / 100, { min: .5, step: .05, plain: true });
		this.#number(t2, "Track", ["letter-spacing"], l => parseFloat(l.css.letterSpacing) || 0, { min: -20, step: .1 });
		const align = this.#seg(this.#row(type, "Align"), [["left", "left"], ["center", "center"], ["right", "right"]], v => this.#once([{ prop: "text-align", value: v }], "Text alignment"), true);
		this.#show.push(l => align.set(l.css.textAlign === "start" ? "left" : l.css.textAlign === "end" ? "right" : l.css.textAlign));

		const paint = this.#section(() => true);
		this.#color(paint, "Text", "color", l => l.words);
		this.#color(paint, "Fill", "background-color", () => true);

		const layout = this.#section(l => l.box);
		const flow = this.#seg(this.#row(layout, "Flow"), [["row", "row"], ["column", "column"], ["grid", "grid"]], v => this.#once(v === "grid" ? [{ prop: "display", value: "grid" }, { prop: "grid-template-columns", value: `repeat(${Math.max(2, this.#look!.columns)}, minmax(0, 1fr))` }] : [{ prop: "display", value: "flex" }, { prop: "flex-direction", value: v }], `Layout ${v}`), true);
		this.#show.push(l => flow.set(l.flow));
		const l2 = this.#add("div", layout, "two");
		this.#select(l2, "", () => [["normal", "Align"], ["stretch", "Stretch"], ["flex-start", "Start"], ["start", "Start"], ["center", "Center"], ["flex-end", "End"], ["end", "End"], ["baseline", "Baseline"]].filter(([v]) => v === this.#look!.css.alignItems || !/^(start|end|normal)$/.test(v)), l => l.css.alignItems, v => [{ prop: "align-items", value: v }], "Align items");
		this.#select(l2, "", () => [["normal", "Justify"], ["flex-start", "Start"], ["start", "Start"], ["center", "Center"], ["flex-end", "End"], ["end", "End"], ["space-between", "Spread"], ["space-around", "Around"], ["space-evenly", "Evenly"]].filter(([v]) => v === this.#look!.css.justifyContent || !/^(start|end|normal)$/.test(v)), l => l.css.justifyContent, v => [{ prop: "justify-content", value: v }], "Justify content");
		this.#number(l2, "Gap", ["column-gap", "row-gap"], l => parseFloat(l.flow === "column" ? l.css.rowGap : l.css.columnGap) || 0, { min: 0 });
		const cols = this.#number(l2, "Columns", ["grid-template-columns"], l => l.columns, { min: 1, plain: true, as: v => `repeat(${Math.max(1, Math.round(v))}, minmax(0, 1fr))` });
		this.#show.push(l => cols.hidden = l.flow !== "grid");

		const space = this.#section(() => true);
		this.#four(space, "Padding", "padding", 0); this.#four(space, "Margin", "margin", -500);
		const size = this.#add("div", space, "two");
		this.#number(size, "W", ["width"], l => Math.round(l.width), { min: 1 }); this.#number(size, "H", ["height"], l => Math.round(l.height), { min: 1 });

		const edge = this.#section(() => true), e2 = this.#add("div", edge, "two");
		this.#number(e2, "Corner", ["border-radius"], l => parseFloat(l.css.borderTopLeftRadius) || 0, { min: 0 });
		this.#number(e2, "Border", ["border-width"], l => Math.max(...[l.css.borderTopWidth, l.css.borderRightWidth, l.css.borderBottomWidth, l.css.borderLeftWidth].map(parseFloat)), { min: 0, also: () => this.#look!.css.borderTopStyle === "none" ? [{ prop: "border-style", value: "solid" }] : [] });
		this.#color(edge, "Border", "border-color", l => ["Top", "Right", "Bottom", "Left"].some(s => parseFloat(l.css.getPropertyValue(`border-${s.toLowerCase()}-width`))));
		this.#select(edge, "Shadow", l => [...Object.keys(SHADOWS).map(k => [k, k]), ...(this.#shadow(l) === "Custom" ? [["Custom", "Custom"]] : [])], l => this.#shadow(l), v => v === "Custom" ? [] : [{ prop: "box-shadow", value: SHADOWS[v] }]);
		this.#number(edge, "Opacity %", ["opacity"], l => Math.round(parseFloat(l.css.opacity) * 100), { min: 0, plain: true, as: v => String(Math.min(100, v) / 100) });
	}
	#shadow(l: Look) { if (l.css.boxShadow === "none") return "None"; const px = l.css.boxShadow.replace(/rgba?\([^)]*\)|color\([^)]*\)/, "").trim(); return Object.keys(SHADOWS).find(k => k !== "None" && px.startsWith(SHADOWS[k].replace(/#.*$/, "").trim().replace(/^0 /, "0px "))) ?? "Custom"; }
	fold(on: boolean) { this.folded = on; this.#body.hidden = on; }
	show(l?: Look) {
		this.el.hidden = !l;
		if (!l) { this.#open = ""; return; }
		if (this.#look?.title !== l.title) this.#open = "";
		this.#look = l;
		for (const f of this.#show) f(l);
	}
	get focused() { const a = (this.el.getRootNode() as ShadowRoot).activeElement; return a && this.el.contains(a) ? a as HTMLElement : undefined; }

	// ---- pieces
	#add<K extends keyof HTMLElementTagNameMap>(tag: K, into: Element, cls = "", text = "") { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; into.append(n); return n; }
	#icon(into: Element, icon: Icon) { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"), p = document.createElementNS("http://www.w3.org/2000/svg", "path"); s.setAttribute("viewBox", "0 0 16 16"); p.setAttribute("d", ICON[icon]); s.append(p); into.append(s); }
	#tool(into: Element, icon: Icon, title: string, run: () => void) { const b = this.#add("button", into); b.title = title; b.setAttribute("aria-label", title.replace(/ \(.*/, "")); this.#icon(b, icon); b.onclick = run; return b; }
	#section(when: (l: Look) => boolean) { const s = this.#add("section", this.#body); this.#show.push(l => s.hidden = !when(l)); return s; }
	#row(into: Element, label: string) { const r = this.#add("div", into, "row"); this.#add("span", r, "", label); return r; }
	#once(edits: Change[], label: string) { this.api.change(edits, { key: `p${++gestures}`, done: true, label }); }
	#seg(into: Element, items: [string, string][], run: (v: string) => void, icons = false) {
		const el = this.#add("div", into, "seg"), all = new Map(items.map(([v, label]) => { const b = this.#add("button", el); if (icons) { this.#icon(b, v as Icon); b.title = v; b.setAttribute("aria-label", v); } else b.textContent = label; b.onclick = () => run(v); return [v, b]; }));
		el.setAttribute("role", "group");
		return { el, set: (v: string) => all.forEach((b, k) => b.setAttribute("aria-pressed", String(k === v))), name: (v: string, s: string) => { all.get(v)!.textContent = s; } };
	}
	#select(into: Element, label: string, options: (l: Look) => string[][], value: (l: Look) => string, run: (v: string) => Change[], aria = label) {
		const s = this.#add("select", label ? this.#row(into, label) : into);
		s.setAttribute("aria-label", aria);
		s.onchange = () => { const edits = run(s.value); if (edits.length) this.#once(edits, aria); s.blur(); };
		let had = "";
		this.#show.push(l => {
			const v = value(l), list = options(l);
			if (!list.some(o => o[0] === v)) list.unshift([v, v]);
			const now = JSON.stringify(list);
			if (now !== had) { had = now; s.replaceChildren(...list.map(([value, text]) => { const o = document.createElement("option"); o.value = value; o.textContent = text; return o; })); }
			s.value = v;
		});
		return s;
	}
	/** Type a number or any CSS value, use the arrow keys, or drag the label sideways. */
	#field(input: HTMLInputElement, handle: HTMLElement | undefined, label: string, read: (l: Look) => number, edits: (v: number | string, exact: boolean, whole: boolean) => Change[], min: number, step: number) {
		let key = "", timer = 0, value = 0, whole = false;
		input.type = "text"; input.spellcheck = false; input.setAttribute("aria-label", label);
		const places = step < 1 ? step < .1 ? 2 : 1 : 0, show = (v: number) => String(+v.toFixed(places || (v % 1 ? 1 : 0)));
		const go = (v: number | string, done: boolean, exact = true) => { key ||= `p${++gestures}`; const phase = { key, done, label }, list = edits(v, exact, whole); if (done) { key = ""; whole = false; } this.api.change(list, phase); };
		const commit = () => { clearTimeout(timer); if (key) go(value, true, false); };
		const nudge = (v: number) => { value = Math.max(min, +v.toFixed(2)); input.value = show(value); go(value, false, false); };
		input.onfocus = () => input.select();
		input.onkeydown = e => {
			if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); nudge(value + (e.key === "ArrowUp" ? 1 : -1) * step * (e.shiftKey ? 10 : 1)); clearTimeout(timer); timer = window.setTimeout(commit, 500); }
			else if (e.key === "Enter") { input.blur(); }
			else if (e.key === "Escape") { input.value = show(value); input.blur(); }
		};
		input.onchange = () => { const s = input.value.trim(), n = Number(s.replace(/px$/, "")); clearTimeout(timer); if (s && Number.isFinite(n)) go(value = Math.max(min, n), true); else if (s) go(s, true); };
		input.onblur = commit;
		if (handle) {
			handle.classList.add("scrub");
			handle.onpointerdown = e => {
				e.preventDefault(); handle.setPointerCapture(e.pointerId);
				let from = value, x = e.clientX, moved = false;
				handle.onpointermove = m => { const d = m.clientX - x; if (!moved && Math.abs(d) < 3) return; moved = whole = true; nudge(from + Math.round(d / 2) * step * (m.shiftKey ? 5 : 1)); };
				handle.onpointerup = handle.onpointercancel = () => { handle.onpointermove = handle.onpointerup = null; if (moved) commit(); else input.focus(); };
			};
		}
		this.#show.push(l => { if (key || (this.focused === input && input.value !== show(value))) return; value = read(l); input.value = Number.isFinite(value) ? show(value) : ""; });
	}
	#number(into: Element, label: string, props: string[], read: (l: Look) => number, o: { min?: number; step?: number; plain?: boolean; as?: (v: number) => string; also?: () => Change[] }) {
		const cell = this.#add("label", into, "cell"), name = this.#add("span", cell, "", label), input = this.#add("input", cell);
		this.#field(input, name, label, read, (v, exact) => [...props.map(prop => typeof v === "string" ? { prop, value: v } : o.as ? { prop, value: o.as(v) } : o.plain ? { prop, value: String(v) } : exact ? { prop, value: `${v}px` } : { prop, px: v }), ...(o.also?.() ?? [])], o.min ?? 0, o.step ?? 1);
		return cell;
	}
	#four(into: Element, label: string, base: string, min: number) {
		const row = this.#row(into, label), four = this.#add("div", row, "four"), name = row.firstElementChild as HTMLElement;
		const sides = ["top", "right", "bottom", "left"];
		sides.forEach((side, i) => {
			const input = this.#add("input", four), prop = `${base}-${side}`;
			input.title = side;
			this.#field(input, i ? undefined : name, `${label} ${side}`, l => Math.round(parseFloat(l.css.getPropertyValue(prop)) * 10) / 10, (v, exact, whole) => (whole ? sides.map(s => `${base}-${s}`) : [prop]).map(prop => typeof v === "string" ? { prop, value: v } : exact ? { prop, value: `${v}px` } : { prop, px: v }), min, 1);
		});
	}
	#color(into: Element, label: string, prop: string, when: (l: Look) => boolean) {
		const row = this.#row(into, label), b = this.#add("button", row, "color"), chip = this.#add("i", b, "chip"), name = this.#add("span", b);
		const more = this.#add("div", into), pots = this.#add("div", more, "pots"), mix = this.#add("div", more, "mix"), pick = this.#add("input", mix), text = this.#add("input", mix);
		const every = this.#add("label", more, "all"), box = this.#add("input", every), note = this.#add("span", every);
		more.style.cssText = "display:grid;gap:6px";
		pick.type = "color"; text.type = "text"; box.type = "checkbox"; text.spellcheck = false;
		pick.setAttribute("aria-label", `${label} color`); text.setAttribute("aria-label", `${label} color value`);
		let key = "", token = "";
		const go = (value: string, done: boolean) => { key ||= `p${++gestures}`; const phase = { key, done, label: `${label} color` }; if (done) key = ""; if (box.checked && token) this.api.token(token, value, phase); else this.api.change([{ prop, value }], phase); };
		b.onclick = () => { this.#open = this.#open === prop ? "" : prop; this.show(this.#look); };
		pick.oninput = () => { text.value = pick.value; go(pick.value, false); }; pick.onchange = () => go(pick.value, true);
		text.onkeydown = e => { if (e.key === "Enter") text.blur(); };
		text.onchange = () => { const v = text.value.trim().replace(/^(?=[0-9a-f]{3,8}$)/i, "#"); if (CSS.supports("color", v)) go(v, true); };
		b.setAttribute("aria-label", `${label} color`);
		this.#show.push(l => {
			row.hidden = !when(l); more.hidden = row.hidden || this.#open !== prop; b.setAttribute("aria-expanded", String(!more.hidden));
			if (row.hidden) return;
			const value = prop === "border-color" ? l.css.borderTopColor : l.css.getPropertyValue(prop), h = hex(value), known = l.colors.find(c => c.hex === h), clear = h.endsWith("00") && h.length === 9;
			chip.style.setProperty("--c", value); name.textContent = clear ? "None" : known?.name ?? h; b.title = h;
			if (more.hidden) return;
			token = /^var\((--[\w-]+)\)$/.exec(this.api.written(prop) ?? "")?.[1] ?? "";
			every.hidden = !token; note.textContent = `Change ${token.replace(/^--(color-)?/, "")} everywhere`;
			if (!token) box.checked = false;
			if (!key) { pick.value = clear ? "#ffffff" : h.slice(0, 7); if (this.focused !== text) text.value = clear ? "transparent" : h; }
			pots.replaceChildren(...l.colors.map(c => { const p = document.createElement("button"); p.className = "chip"; p.style.setProperty("--c", c.hex); p.title = c.name ? `${c.name} ${c.hex}` : c.hex; p.setAttribute("aria-label", p.title); p.setAttribute("aria-pressed", String(c.hex === h)); p.onclick = () => { box.checked = false; go(c.value, true); }; return p; }));
		});
	}
}
