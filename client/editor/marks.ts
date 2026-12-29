// Everything the editor draws, in a closed shadow root in the top layer. A clear shield over the page takes the mouse,
// so the page's own hover effects and handlers stay quiet while you point.
const SHEET = `
:host { all: initial !important; position: fixed !important; inset: 0 !important; width: auto !important; height: auto !important; margin: 0 !important; padding: 0 !important; border: 0 !important; background: none !important; overflow: visible !important; pointer-events: none !important; z-index: 2147483647 !important; display: block !important; }
:host::backdrop { display: none !important; }
* { box-sizing: border-box; }
.layer > *, .box, .bar, .ink, .shield { position: fixed; left: 0; top: 0; }
.shield { inset: 0; }
.shield.on { pointer-events: auto; cursor: crosshair; }
.box, .drop, .guide, .tag { opacity: 0; }
.box.on, .drop.on, .guide.on, .tag.on { opacity: 1; }
.box { border-radius: 2px; }
.hover { box-shadow: 0 0 0 1px #ff5a36, 0 0 0 2px #fff6; }
.pick { box-shadow: 0 0 0 1.5px #ff5a36, 0 0 0 2.5px #fff9; }
.also { border: 1px dashed #ff5a36; }
.near { box-shadow: 0 0 0 1.5px #ff5a36; background: #ff5a361f; }
.area { border: 1px solid #ff5a36; background: #ff5a3612; }
.zone { background: #ff5a3638; border-radius: 0; }
.tag { font: 500 11px/1 ui-monospace, Menlo, monospace; color: #fff; background: #ff5a36; padding: 4px 6px; border-radius: 3px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.tag i { font-style: normal; opacity: .75; }
.bar { background: #ff5a36; border-radius: 3px; box-shadow: 0 0 0 1px #fffc; }
.bar.size { background: #fff; box-shadow: 0 0 0 1.5px #ff5a36; border-radius: 2px; }
.bar.hot { box-shadow: 0 0 0 2px #fff, 0 0 0 4px #ff5a3666; }
.drop { background: #ff5a36; border-radius: 2px; box-shadow: 0 0 0 1px #fff; }
.guide { background: repeating-linear-gradient(var(--a), #ff5a36 0 6px, #0000 6px 11px); transition: opacity .3s; }
.ink { inset: 0; width: 100%; height: 100%; overflow: visible; fill: none; stroke: #ff5a36; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
.ink path { filter: drop-shadow(0 0 1px #fff); }
.ink .tail { opacity: .35; stroke-width: 2.5; }
.ink .closed { fill: #ff5a3614; }
.ink .faint { opacity: .22; }
.ink .scrub { stroke-width: 9; opacity: .5; }
.ink .gone { opacity: 0; transition: opacity .7s .15s; }
@media (prefers-reduced-motion: reduce) { .ink .gone { transition: none; } }
`;
export type Rect = { left: number; top: number; width: number; height: number };
export type Bar = Rect & { kind: "size" | "space"; hot?: boolean };
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, into: Node) => { const n = document.createElement(tag); n.className = cls; into.appendChild(n); return n; };

export class Marks {
	readonly host = document.createElement("riff-marks"); readonly root: ShadowRoot; readonly shield: HTMLElement;
	#layer: HTMLElement; #pools = new Map<string, HTMLElement[]>(); #ink: SVGSVGElement; #path: SVGPathElement; #tail: SVGPathElement;
	#drop: HTMLElement; #guide: HTMLElement; #tag: HTMLElement; #guideTimer = 0;
	constructor(more: string) {
		this.root = this.host.attachShadow({ mode: "closed" });
		// Constructed sheets work under a site's content security policy, where <style> may not.
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(SHEET + more);
		this.root.adoptedStyleSheets = [sheet];
		this.shield = el("div", "shield", this.root);
		this.#layer = el("div", "layer", this.root);
		const svg = (tag: string, into: Node) => into.appendChild(document.createElementNS("http://www.w3.org/2000/svg", tag));
		this.#ink = svg("svg", this.#layer) as SVGSVGElement; this.#ink.setAttribute("class", "ink");
		this.#tail = svg("path", this.#ink) as SVGPathElement; this.#tail.setAttribute("class", "tail");
		this.#path = svg("path", this.#ink) as SVGPathElement;
		this.#guide = el("div", "guide", this.#layer); this.#drop = el("div", "drop", this.#layer); this.#tag = el("div", "tag", this.#layer);
		this.host.popover = "manual";
		this.raise();
		// A dialog the page opens goes above everything, so go above it again.
		addEventListener("toggle", e => { if (e.target !== this.host && (e.target as Element).localName !== "riff-bar" && (e as ToggleEvent).newState === "open") this.raise(); }, true);
		// And when that dialog closes, or the page throws it away, come back out.
		setInterval(() => { if (!this.host.isConnected || !this.host.checkVisibility()) this.raise(); }, 400);
	}
	raise() {
		const modal = [...document.querySelectorAll("dialog:modal")].at(-1) ?? document.documentElement;
		if (this.host.parentElement !== modal) modal.append(this.host);
		if (this.host.matches(":popover-open")) this.host.hidePopover();
		this.host.showPopover();
		// On a real site Riff's bar is a layer of its own, above this one.
		const bar = document.querySelector<HTMLElement>("riff-bar");
		if (!bar) return;
		if (bar.matches(":popover-open")) bar.hidePopover();
		// Nothing outside an open dialog can be clicked, so the bar goes inside, without reloading its frame.
		if (bar.parentElement !== modal) (modal as any).moveBefore?.(bar, null);
		bar.showPopover();
	}
	static put(n: HTMLElement, r: Rect) { n.style.transform = `translate(${r.left}px,${r.top}px)`; n.style.width = r.width + "px"; n.style.height = r.height + "px"; }
	boxes(kind: "hover" | "pick" | "also" | "near" | "zone" | "area", rects: Rect[]) {
		const pool = this.#pools.get(kind) ?? []; this.#pools.set(kind, pool);
		while (pool.length < rects.length) { const n = el("div", `box ${kind}`, this.#layer); this.#layer.insertBefore(n, this.#ink); pool.push(n); }
		pool.forEach((n, i) => { n.classList.toggle("on", !!rects[i]); if (rects[i]) Marks.put(n, rects[i]); });
	}
	bars(list: Bar[]) {
		const pool = this.#pools.get("bars") ?? []; this.#pools.set("bars", pool);
		while (pool.length < list.length) pool.push(el("div", "bar", this.#layer));
		pool.forEach((n, i) => { const b = list[i]; n.hidden = !b; n.style.display = b ? "" : "none"; if (b) { n.className = `bar ${b.kind}${b.hot ? " hot" : ""}`; Marks.put(n, b); } });
	}
	/** A small label. The part after a tab is quieter. */
	tag(text: string, x = 0, y = 0) {
		this.#tag.classList.toggle("on", !!text);
		if (!text) return;
		const [main, more] = text.split("\t");
		if (this.#tag.dataset.t !== text) { this.#tag.dataset.t = text; this.#tag.textContent = main; if (more) { const i = document.createElement("i"); i.textContent = " " + more; this.#tag.append(i); } }
		const w = this.#tag.offsetWidth;
		this.#tag.style.transform = `translate(${Math.round(Math.max(4, Math.min(innerWidth - w - 4, x)))}px,${Math.round(Math.max(4, Math.min(innerHeight - 24, y)))}px)`;
	}
	drop(line?: { x: number; y: number; w: number; h: number }) {
		this.#drop.classList.toggle("on", !!line);
		if (line) Marks.put(this.#drop, { left: line.x - (line.w ? 0 : 1.5), top: line.y - (line.h ? 0 : 1.5), width: line.w || 3, height: line.h || 3 });
	}
	ink(points: { x: number; y: number }[], look: "" | "closed" | "scrub" | "faint" = "") {
		this.#path.setAttribute("class", look);
		this.#path.setAttribute("d", draw(points) + (look === "closed" ? "Z" : ""));
	}
	fade() { this.#path.classList.add("gone"); }
	tail(points: { x: number; y: number }[]) { this.#tail.setAttribute("d", draw(points)); }
	guide(dir?: "h" | "v", at = 0) {
		clearTimeout(this.#guideTimer);
		this.#guide.classList.toggle("on", !!dir);
		if (!dir) return;
		this.#guide.style.setProperty("--a", dir === "h" ? "90deg" : "180deg");
		Marks.put(this.#guide, dir === "h" ? { left: 0, top: at - .75, width: innerWidth, height: 1.5 } : { left: at - .75, top: 0, width: 1.5, height: innerHeight });
		this.#guideTimer = window.setTimeout(() => this.guide(), 6000);
	}
	/** Riff's own pointer, showing what it's working on. */
}
const draw = (p: { x: number; y: number }[]) => p.length < 2 ? "" : p.map((q, i) => `${i ? "L" : "M"}${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join("");
