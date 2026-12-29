// The same page as a phone shows it, beside the one being edited. On a real site it's the site itself in a narrow frame, so its
// own scripts, menus and media queries run, and a saved change arrives the way it does everywhere else. It scrolls along with
// the page, works like a phone's, and pointing at something in it means that thing, on phones.
import { at, describe, idOf, pick } from "./editor/handles.ts";

export const PHONE = `
.phone { position: fixed; z-index: 1; top: 12px; right: 12px; width: 390px; height: min(844px, calc(100vh - 24px - var(--foot, 0px))); display: grid; grid-template-rows: 26px 1fr; pointer-events: auto; border-radius: 16px; overflow: hidden; background: #1b1a18; color: #f4f1ea; box-shadow: 0 0 0 1px #0003, 0 14px 50px #0005; font: 500 12px/26px "Avenir Next", Avenir, "Segoe UI", system-ui, sans-serif; }
.phone header { display: flex; justify-content: space-between; padding: 0 4px 0 12px; cursor: grab; touch-action: none; user-select: none; }
.phone button { all: unset; width: 26px; text-align: center; cursor: pointer; font-size: 16px; } .phone button:focus-visible { outline: 2px solid #ff5a36; outline-offset: -3px; }
.phone iframe { width: 390px; height: 100%; border: 0; background: #fff; }
.phone p { margin: 0; padding: 24px; line-height: 1.4; }
`;
export const BESIDE = " (seen in the PHONE VIEW, 390px wide)";

/** The way down to an element, for finding its twin in another copy of the page, and how far through it the middle of the window is. */
export type Spot = { way: [number, string, string][]; part: number };
const LINE = .35, kids = (el: Element) => [...el.children].filter(c => !/^(SCRIPT|STYLE|LINK|TEMPLATE|NOSCRIPT|RIFF-.*)$/.test(c.tagName) && !c.hasAttribute("data-riff-made"));
function wayTo(el: Element): Spot["way"] { const out: Spot["way"] = []; for (let e = el; e !== e.ownerDocument.body && e.parentElement; e = e.parentElement) out.unshift([kids(e.parentElement).indexOf(e), e.tagName, e.className?.toString() ?? ""]); return out; }
/** As far down as both copies agree. */
function follow(doc: Document, way: Spot["way"]): Element {
	let el: Element = doc.body;
	for (const [i, tag, cls] of way) { const all = kids(el), next = all[i]?.tagName === tag ? all[i] : all.find(c => c.tagName === tag && c.className?.toString() === cls); if (!next) break; el = next; }
	return el;
}
export function spot(): Spot {
	const y = innerHeight * LINE;
	let el = at(innerWidth / 2, y) ?? document.body;
	// What stays put while the page scrolls says nothing about where we are. What it's in does.
	for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) if (/sticky|fixed/.test(getComputedStyle(e).position)) el = e.parentElement ?? document.body;
	const r = el.getBoundingClientRect();
	return { way: wayTo(el), part: (y - r.top) / (r.height || 1) };
}
export function show(doc: Document, s: Spot) {
	const view = doc.defaultView, el = doc.body && follow(doc, s.way);
	if (!view || !el) return;
	const r = el.getBoundingClientRect();
	view.scrollTo({ top: view.scrollY + r.top + r.height * s.part - view.innerHeight * LINE, behavior: "instant" });
}

type Link = { send(m: object): void; describe(el: Element): string; /** The mouse left the page for the phone. */ left(): void; hot(): boolean };
export class Phone {
	#box?: HTMLElement; #frame?: HTMLIFrameElement; #over = ""; #soon = 0; #url = "";
	constructor(readonly root: ShadowRoot, readonly link: Link) {
		addEventListener("scroll", () => this.#follow(), { passive: true, capture: true });
		(window as any).navigation?.addEventListener("currententrychange", () => { if (this.#frame && location.href !== this.#url) this.#frame.src = this.#url = location.href; });
		try { if (sessionStorage.getItem("riff-phone")) this.open(true); } catch { /* blocked */ }
	}
	/** For a bar that wasn't there yet when this opened. */
	resay() { if (this.#box) this.link.send({ type: "phone", on: true }); }
	open(on: boolean) {
		this.#over = "";
		try { on ? sessionStorage.setItem("riff-phone", "1") : sessionStorage.removeItem("riff-phone"); } catch { /* blocked */ }
		(this.root.host as HTMLElement).style.setProperty("--beside", on ? "402px" : "0px");
		this.link.send({ type: "phone", on });
		if (!on) { this.#box?.remove(); this.#box = this.#frame = undefined; return; }
		if (this.#box) return;
		const box = this.#box = document.createElement("div"), head = document.createElement("header"), close = document.createElement("button"), frame = this.#frame = document.createElement("iframe");
		box.className = "phone"; head.textContent = "Phone"; close.textContent = "×"; close.setAttribute("aria-label", "Close the phone view"); frame.title = "This page on a phone";
		close.onclick = () => this.open(false);
		head.append(close); box.append(head, frame); this.root.append(box);
		head.onpointerdown = e => {
			if (e.target === close) return;
			head.setPointerCapture(e.pointerId);
			const r = box.getBoundingClientRect(), move = (m: PointerEvent) => { box.style.right = "auto"; box.style.left = `${Math.max(0, Math.min(innerWidth - r.width, r.left + m.clientX - e.clientX))}px`; box.style.top = `${Math.max(0, Math.min(innerHeight - 60, r.top + m.clientY - e.clientY))}px`; };
			head.addEventListener("pointermove", move); head.addEventListener("lostpointercapture", () => head.removeEventListener("pointermove", move), { once: true });
		};
		frame.onload = () => this.#loaded();
		frame.src = this.#url = location.href;
	}
	#loaded() {
		this.#over = "";
		const doc = this.#frame?.contentDocument;
		if (!doc?.body) { const p = document.createElement("p"); p.textContent = "This site doesn’t let itself be shown in a frame, so there’s no phone view of it."; this.#frame?.replaceWith(p); return; }
		doc.documentElement.style.scrollbarWidth = "none"; // as on a phone, where it takes no room
		const over = (e: PointerEvent) => {
			const hit = pick(e.target as Element), twin = hit && pick(follow(document, wayTo(hit)));
			if (!hit || !twin || twin === document.body) return;
			const id = idOf(twin);
			if (id === this.#over) return;
			if (!this.#over) this.link.left();
			this.#over = id;
			// Its size and type are the phone's, not the big page's.
			this.link.send({ type: "pointer", id, what: `${describe(twin).replace(/ Now: .*/s, "")} Now, on a phone: ${describe(hit).replace(/^.*? Now: /s, "")}${this.link.describe(twin)}${BESIDE}` });
		};
		doc.addEventListener("pointermove", over, { passive: true });
		doc.documentElement.addEventListener("pointerleave", () => { this.#over = ""; this.link.send({ type: "pointer", out: true, id: "" }); });
		this.#follow();
		setTimeout(() => this.#follow(), 600); // fonts and pictures have moved things by then
	}
	#follow() {
		const doc = this.#frame?.contentDocument;
		if (doc && !this.#over) this.#soon ||= requestAnimationFrame(() => { this.#soon = 0; scrollY ? show(doc, spot()) : doc.defaultView?.scrollTo(0, 0); });
	}
	/** A change was saved. A site that updates itself does it in here too. */
	saved() { if (this.#frame && !this.link.hot()) this.#frame.contentWindow?.location.reload(); }
}
