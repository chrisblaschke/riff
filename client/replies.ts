// What Riff shows on the page when it's talking with someone: what it's hearing about, what just changed, what it says and
// what it asks. Mounts into any root (a closed shadow root keeps the page's CSS and scripts out) and needs nothing else of Riff.
type Msg = Record<string, any>;
type Change = { target: string; prop: string; from?: string; to?: string; n?: number };
export type RepliesOptions = {
	/** Find what a handle ("@12") or a CSS selector refers to, on screen if possible. */
	find: (target: string) => Element | null | undefined;
	/** Answers to questions: {type:"pick"|"try", id, n} and {type:"dismiss", id}. */
	send: (m: Msg) => void;
	/** Space to keep clear at the bottom, for a toolbar. */
	bottom?: number;
	/** Something else already shows that Riff is listening, so only mark elements. */
	quiet?: boolean;
	/** The name of a design token's slider, if it has one. */
	label?: (token: string) => string | undefined;
};

const CSS_TEXT = `
	.r{all:initial;pointer-events:none;position:fixed;left:0;top:0;box-sizing:border-box;font:500 13px/1.35 "Avenir Next",Avenir,"Segoe UI",system-ui,sans-serif;color:#f4f1ea;opacity:0;visibility:hidden;transition:opacity .14s,visibility 0s .14s}
	.r.on{opacity:1;visibility:visible;transition:opacity .14s}
	.r *{box-sizing:border-box}
	.aim{border:2px solid #ff5a36;border-radius:5px}
	.ear{display:flex;align-items:center;gap:7px;padding:4px 9px 4px 7px;border-radius:7px;background:#ff5a36;color:#1b1a18;font-size:12px;font-weight:600;white-space:nowrap}
	.bars{display:flex;align-items:center;gap:2px;height:13px}
	.bars i{width:3px;height:13px;border-radius:2px;background:#1b1a18;transform:scaleY(.22);transition:transform .07s linear}
	.ear.working .bars i{animation:work .9s ease-in-out infinite}
	.ear.working .bars i:nth-child(2){animation-delay:.14s}.ear.working .bars i:nth-child(3){animation-delay:.28s}
	@keyframes work{0%,60%,100%{transform:scaleY(.22)}30%{transform:scaleY(.8)}}
	.cap{display:flex;gap:10px;padding:5px 9px;border-radius:7px;background:#1b1a18;font-size:12.5px;white-space:nowrap;box-shadow:0 2px 10px #0003}
	.cap span{display:flex;align-items:center;gap:5px}
	.cap em{font-style:normal;color:#b5afa3}
	.dot{width:11px;height:11px;border-radius:50%;box-shadow:inset 0 0 0 1px #fff5;flex:none}
	.talk{max-width:min(380px,calc(100vw - 24px));padding:10px 14px;border-radius:14px;background:#1b1a18;font-size:16px;line-height:1.35;text-wrap:pretty;box-shadow:0 8px 30px #0004}
	.who{display:block;font-size:12.5px;color:#b5afa3;margin-bottom:2px}
	.ask{pointer-events:auto;padding:12px 8px 8px;min-width:220px}
	.ask p{margin:0 6px 8px}
	.ask .who{margin:0 6px 2px}
	.ask p{padding-right:22px}
	.ask em{font-style:normal;font-size:12.5px;color:#b5afa3;margin-left:auto}
	.ask button{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:10px;width:100%;min-height:36px;padding:5px 8px;border-radius:9px;cursor:pointer;font-size:15px}
	.ask button:hover,.ask button:focus-visible{background:#ffffff1c}
	.ask button:focus-visible{outline:2px solid #ff5a36;outline-offset:-2px}
	.ask kbd{font:600 12px/20px inherit;font-family:inherit;width:20px;text-align:center;border-radius:5px;background:#ffffff24;flex:none}
	.ask .x{position:absolute;right:6px;top:6px;width:28px;min-height:28px;padding:0;justify-content:center;color:#b5afa3;font-size:18px}
	@media (prefers-reduced-motion:reduce){.r,.r.on,.bars i{transition:none}.ear.working .bars i{animation:none;transform:scaleY(.5)}}
`;
const NAMES: Record<string, string> = { "font-size": "Size", "background-color": "Background", color: "Text color", "border-radius": "Corners", "font-weight": "Weight", "font-family": "Typeface", "box-shadow": "Shadow", "grid-template-columns": "Columns", class: "Style", href: "Link" };
const KINDS: Record<string, string> = { h1: "headline", h2: "heading", h3: "heading", h4: "heading", p: "text", a: "link", img: "image", svg: "drawing", ul: "list", ol: "list", li: "list item", nav: "navigation", header: "header", footer: "footer", section: "section", button: "button", input: "field", form: "form", figure: "figure", blockquote: "quote" };
const human = (s: string) => { const t = s.replace(/^--/, "").replaceAll("-", " "); return t[0].toUpperCase() + t.slice(1); };
export const kind = (el: Element) => KINDS[el.tagName.toLowerCase()] ?? (el.classList[0] ?? "part").replaceAll(/[-_]/g, " ");

export function mountReplies(root: ShadowRoot | HTMLElement, o: RepliesOptions) {
	const doc = root.ownerDocument!, make = (cls: string, parent: Element | ShadowRoot = root, tag = "div") => { const e = doc.createElement(tag); e.className = cls; parent.append(e); return e; };
	// Constructed sheets also work on sites whose security policy blocks <style>.
	if (root instanceof ShadowRoot) { const sheet = new CSSStyleSheet(); sheet.replaceSync(CSS_TEXT); root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet]; }
	else make("", root, "style").textContent = CSS_TEXT;
	const aim = make("r aim"), ear = make("r ear"), bars = make("bars", ear), earName = make("", ear, "span"), talk = make("r talk"), ask = make("r talk ask");
	for (let i = 0; i < 3; i++) make("", bars, "i");
	talk.setAttribute("role", "status"); ask.setAttribute("role", "group");
	const caps = new Map<string, { box: HTMLElement; props: Map<string, Change>; timer: number }>();
	let state = "idle", answered = false, pointed: Element | null | undefined, guess = "", talkAt = "", talkTimer = 0, question: Msg | undefined, layer = 0;

	/** Put a box next to an element without covering words: after its last line, else above, below, or inside its lower edge. */
	function beside(box: HTMLElement, el: Element, gap = 8) {
		const r = el.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight, floor = innerHeight - (o.bottom ?? 12), left = Math.max(8, Math.min(innerWidth - w - 8, r.left));
		const free = ([x, y]: number[]) => x + w <= innerWidth - 8 && y >= 8 && y + h <= floor && !placed.some(t => x < t.right + 4 && x + w > t.left - 4 && y < t.bottom + 4 && y + h > t.top - 4);
		const spots = [[left, r.top - h - gap], [left, r.bottom + gap], [left, r.bottom - h - gap], [left, r.top + gap], [left, r.bottom + gap * 2 + h]];
		if ([...el.childNodes].some(n => n.nodeType === 3 && n.nodeValue!.trim())) {
			// Its words are often much narrower than its box. Buttons and links are their box.
			const range = doc.createRange(); range.selectNodeContents(el);
			const lines = getComputedStyle(el).display === "block" ? [...range.getClientRects()] : [r], last = lines.at(-1);
			if (last) spots.unshift(h <= last.height + 8 ? [last.right + 12, last.top + (last.height - h) / 2] : [Math.max(...lines.map(l => l.right)) + 20, lines[0].top]);
		}
		const [x, y] = spots.find(free) ?? [left, Math.max(8, Math.min(floor - h, r.bottom + gap))];
		box.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
		placed.push(new DOMRect(x, y, w, h));
	}
	const low = (box: HTMLElement) => { const y = innerHeight - (o.bottom ?? 12) - box.offsetHeight - 8 - lowest; lowest += box.offsetHeight + 8; box.style.transform = `translate(${Math.round((innerWidth - box.offsetWidth) / 2)}px,${Math.round(y)}px)`; };
	const seen = (el?: Element | null) => { const r = el?.getBoundingClientRect(); return !!r && r.width > 0 && r.bottom > 0 && r.top < innerHeight - (o.bottom ?? 0) && r.right > 0 && r.left < innerWidth; };
	let placed: DOMRect[] = [], lowest = 0;

	/** Everything follows its element. Call after a paint, scroll or resize. */
	function place() {
		placed = []; lowest = 0;
		const el = pointed ?? (guess ? o.find(guess) : null), on = state !== "idle";
		const marked = on && seen(el) && el !== doc.body && el !== doc.documentElement;
		aim.classList.toggle("on", !!marked);
		ear.classList.toggle("on", !!marked || (on && !o.quiet));
		ear.classList.toggle("working", state === "working");
		if (marked) {
			const r = el!.getBoundingClientRect(), top = Math.max(3, r.top - 5), left = Math.max(3, r.left - 5);
			aim.style.transform = `translate(${left}px,${top}px)`;
			aim.style.width = Math.min(innerWidth - 3, r.right + 5) - left + "px"; aim.style.height = Math.min(innerHeight - 3, r.bottom + 5) - top + "px";
			earName.textContent = kind(el!);
			const y = top - ear.offsetHeight - 4;
			ear.style.transform = `translate(${left}px,${y < 4 ? top + 6 : y}px)`;
			placed.push(new DOMRect(left, y < 4 ? top + 6 : y, ear.offsetWidth, ear.offsetHeight));
		} else if (on) { earName.textContent = state === "hearing" ? "Hearing you" : "On it"; if (!o.quiet) low(ear); }
		if (question) { const at = question.at && o.find("@" + question.at); seen(at) ? beside(ask, at!) : low(ask); }
		if (talk.classList.contains("on")) { const at = talkAt && o.find("@" + talkAt); at && seen(at) ? beside(talk, at) : low(talk); }
		for (const [target, c] of caps) { const at = o.find(target); c.box.classList.toggle("on", seen(at)); if (seen(at)) beside(c.box, at!); }
	}

	function value(v: string) {
		const s = doc.createElement("span");
		if (/^(#|rgb|hsl|okl|lab|lch|color\()/i.test(v) && CSS.supports("color", v)) { const dot = make("dot", s); dot.style.background = v; return s; }
		s.textContent = v.replace(/var\(--([\w-]+)\)/g, "$1").replace(/^([\w.]+)px$/, "$1");
		return s;
	}
	/** Say what the eye can't tell: the numbers, the old words, how many places. The change itself is already visible. */
	function describe(c: Change) {
		const line = doc.createElement("span"), name = c.target.startsWith(":root") ? o.label?.(c.prop) ?? human(c.prop) : NAMES[c.prop] ?? human(c.prop);
		const plain = (v?: string) => !v || (v.length <= 30 && !/[\n{]|(calc|clamp|min|max)\(/.test(v));
		if (c.prop === "code") { line.append("Writing the code"); return line; }
		if (c.prop === "text") { if (!c.from) return; line.append(`Was “${c.from.length > 40 ? c.from.slice(0, 39) + "…" : c.from}”`); return line; }
		if (c.prop === "class" || !plain(c.to)) { line.append(name); return line; }
		const em = make("", line, "em"); em.textContent = name;
		if (c.from) line.append(...(plain(c.from) ? [value(c.from)] : []), "→");
		line.append(c.to ? value(c.to) : "none");
		return line;
	}
	function changed(m: Msg) {
		if (m.layer !== layer) { layer = m.layer; for (const c of caps.values()) { clearTimeout(c.timer); c.box.remove(); } caps.clear(); }
		for (const c of m.changes as Change[]) {
			if (["page", "rules", "added", "replaced", "moved", "removed"].includes(c.prop) || c.target === "page") continue;
			// A new color on the thing itself is plain to see. That a token changed it everywhere is not.
			if (!c.target.startsWith(":root") && /color|background|fill|stroke|shadow/.test(c.prop)) continue;
			const target = c.target === ":root" ? `:root ${c.prop}` : c.target, had = caps.get(target);
			if (!had && caps.size >= 3) continue;
			const cap = had ?? { box: make("r cap"), props: new Map<string, Change>(), timer: 0 };
			caps.set(target, cap); cap.props.set(c.prop, c);
			const lines = [...cap.props.values()].map(describe).filter(x => !!x), count = c.n ?? (c.target.startsWith("@") ? 1 : many(c.target));
			if (!lines.length) { cap.box.remove(); caps.delete(target); continue; }
			cap.box.replaceChildren(...lines.slice(0, 2));
			const extra = [lines.length > 2 ? `+${lines.length - 2} more` : "", count > 1 ? `in ${count} places` : ""].filter(Boolean).join(", ");
			if (extra) make("", cap.box, "em").textContent = extra;
			clearTimeout(cap.timer);
			cap.timer = window.setTimeout(() => { cap.box.classList.remove("on"); caps.delete(target); setTimeout(() => cap.box.remove(), 200); }, 2800);
		}
		done(); // the change itself is the answer now
		place();
	}
	const done = () => { answered = true; if (state === "working") state = "idle"; };
	const many = (selector: string) => { try { return doc.querySelectorAll(selector).length; } catch { return 1; } };

	function said(m: Msg) {
		talk.replaceChildren(...(m.from ? [who(m.from)] : []), m.text);
		talkAt = m.at ?? "";
		talk.classList.add("on");
		clearTimeout(talkTimer);
		if (m.whole) talkTimer = window.setTimeout(() => talk.classList.remove("on"), 1800 + m.text.length * 65);
		done();
		place();
	}
	const who = (name: string) => { const s = doc.createElement("span"); s.className = "who"; s.textContent = name; return s; };
	function asked(m: Msg) {
		question = m.id ? m : undefined;
		ask.classList.toggle("on", !!question);
		if (question) {
			const p = doc.createElement("p"); p.textContent = m.question; ask.setAttribute("aria-label", m.question);
			ask.replaceChildren(...(m.from ? [who(m.from)] : []), p, ...m.options.map((label: string, i: number) => {
				const b = doc.createElement("button"), k = doc.createElement("kbd"); k.textContent = String(i + 1); b.append(k, label); if (m.now === i + 1) make("", b, "em").textContent = "now";
				const go = (type: string, n: number) => (e: Event) => { if (e.isTrusted) o.send({ type, id: m.id, n }); };
				b.onclick = go("pick", i + 1); b.onpointerenter = b.onfocus = go("try", i + 1); b.onpointerleave = b.onblur = go("try", 0);
				return b;
			}));
			const x = doc.createElement("button"); x.className = "x"; x.textContent = "×"; x.setAttribute("aria-label", "Dismiss"); x.onclick = e => { if (e.isTrusted) o.send({ type: "dismiss", id: m.id }); };
			ask.append(x);
			talk.classList.remove("on");
			done();
		}
		place();
	}
	return {
		receive(m: Msg) {
			if (m.type === "state") { if (m.state !== "working") { answered = false; if (m.state !== state) guess = ""; } state = m.state === "working" && answered ? "idle" : m.state; place(); }
			else if (m.type === "level") { [...bars.children].forEach((b, i) => { (b as HTMLElement).style.transform = state === "hearing" ? `scaleY(${Math.min(1, .22 + m.level * [6, 9, 5][i])})` : ""; }); }
			else if (m.type === "aim") { guess = "@" + m.id; pointed = undefined; place(); }
			else if (m.type === "changes") changed(m);
			else if (m.type === "say") said(m);
			else if (m.type === "ask") asked(m);
		},
		/** The element under the pointer, or the pinned one. */
		point(el: Element | null | undefined) { if (el === pointed) return; pointed = el; if (state === "hearing") place(); },
		place,
	};
}
