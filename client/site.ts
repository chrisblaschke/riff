// The preview layer for a real site. Riff doesn't own this DOM: a framework does, and may redraw it at any moment. So a change
// is shown as an overlay that can be taken off again (one stylesheet, plus words, attributes and nodes that are put back if the
// page redraws), until the site itself delivers the same thing from its source. Then the overlay goes, in the same frame.
import { texts } from "./editor/local.ts";
import type { Op } from "../server/ops.ts";
import type { Fact, OpFact, Rule, Spot, StyleFact } from "../server/apps/facts.ts";

type Edit = { n: number; ops: Op[]; saved: boolean; landed: boolean };
type Doc = { edits: Edit[]; extra: string };
type StylePlan = { how: StyleFact["how"]; rule?: Rule; tokens: string[]; sel: string; n: number; mark?: string; home?: Spot; was: Record<string, string>; prop: Record<string, string> };
type Item =
	| { t: "style"; el?: Element; id: string; sel: string; css: string; state?: string; longs: string[]; plan: StylePlan }
	| { t: "text"; el: Element; node: Text; orig: string; want: string; truth?: string }
	| { t: "attr"; el: Element; name: string; orig: string | null; want: string | null; truth?: string | null }
	| { t: "node"; act: "insert" | "replace" | "remove" | "move"; el: Element; who: string; pos?: string; ref?: Element; made: Element[]; sig: string; refSig?: string; had: Element[]; seen: number }
	| { t: "loose" };
type Known = { edit: Edit; items: Item[]; savedAt: number; undoing?: number };
type Flat = { sel: string; style: CSSStyleDeclaration; media: string; sheet: string; rank: number; order: number; utility: boolean };

const ask = (el: EventTarget, q: object): { answer: any; hits: Element[] } => {
	let answer: any = null; const hits: Element[] = [], hit = (e: Event) => { hits.push(e.target as Element); }, got = (e: Event) => { try { answer = JSON.parse((e as CustomEvent).detail); } catch { /* a page can say anything */ } };
	addEventListener("riff-hit", hit, true); addEventListener("riff-answer", got, { once: true });
	el.dispatchEvent(new CustomEvent("riff-ask", { detail: JSON.stringify(q) }));
	removeEventListener("riff-hit", hit, true); removeEventListener("riff-answer", got);
	return { answer, hits };
};
const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const words = (s: string | null) => (s ?? "").split(/\s+/).filter(Boolean);
const byId = (id: string) => id === "body" ? document.body : document.querySelector(`[data-r="${CSS.escape(id)}"]`) ?? undefined;
const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|LINK|META|RIFF-MARKS|RIFF-BAR|NEXT-ROUTE-ANNOUNCER|NEXTJS-PORTAL|ASTRO-DEV-TOOLBAR|VITE-ERROR-OVERLAY)$/;
const own = (el: Element) => [...el.childNodes].filter((c): c is Text => c.nodeType === 3 && !!c.nodeValue!.trim());
const dummy = document.createElement("i").style;
function longhands(css: string): string[] { dummy.cssText = css; return [...dummy]; }

export function attach(tell: (m: object) => void, onReady: () => void) {
	const preview = new CSSStyleSheet(), quiet = new CSSStyleSheet();
	quiet.replaceSync("*,*::before,*::after{transition:none!important}"); quiet.disabled = true;
	const known = new Map<number, Known>(), ours = new WeakSet<Node>(), plans = new Map<string, StylePlan>();
	let doc: Doc = { edits: [], extra: "" }, ready = false, painted = false, kind = "", hot = false, base: Document | undefined, sheetText: Map<string, string> | undefined, outlined = 0, polling = 0;

	// ---- handles
	let next = 0;
	const places = new Map<string, { id: string; el?: Element; cls?: string }>(), KEY = "riff-handles";
	try { const s = JSON.parse(sessionStorage.getItem(KEY) ?? ""); if (s.url === location.href) { next = s.next; for (const [p, id, cls] of s.places) places.set(p, { id, cls }); } } catch { /* first visit */ }
	addEventListener("pagehide", () => { try { sessionStorage.setItem(KEY, JSON.stringify({ url: location.href, next, places: [...places].slice(0, 6000).map(([p, v]) => [p, v.id, v.el ? v.el.getAttribute("class") ?? "" : v.cls ?? ""]) })); } catch { /* full or blocked */ } });
	function stamp() {
		const cold = new Set(ask(document.body, { q: "cold" }).hits);
		const walk = (el: Element, path: string) => {
			let i = 0;
			for (const c of el.children) {
				if (SKIP.test(c.tagName) || ours.has(c) || cold.has(c)) continue;
				// One with an id is known by that, so taking out or moving a section doesn't hand its neighbour's handle to the next one after a reload.
				const p = c.id && c.ownerDocument.getElementById(c.id) === c ? `#${c.id}` : `${path}>${c.tagName}${i++}`;
				if (!c.hasAttribute("data-r")) {
					// A framework that redraws an element makes a new one in the same place. It keeps its handle, so pins and changes follow.
					let was = places.get(p);
					if (was?.cls && c.classList.length && !was.cls.split(/\s+/).some(x => c.classList.contains(x))) { was = undefined; for (const k of places.keys()) if (k.startsWith(p + ">")) places.delete(k); } // something else is there now
					const id = was && !was.el?.isConnected ? was.id : String(++next);
					c.setAttribute("data-r", id); places.set(p, { id, el: c });
				}
				if (c.tagName.toLowerCase() !== "svg") walk(c, p);
			}
		};
		walk(document.body, "");
	}

	// ---- the page's own CSS rules
	let rules: Flat[] | undefined;
	function flat(): Flat[] {
		if (rules) return rules;
		const out: Flat[] = [], layers: string[] = [], rank = (l: string) => { if (!l) return 1e6; let i = layers.indexOf(l); if (i < 0) i = layers.push(l) - 1; return i; };
		const go = (list: CSSRuleList, parent: string, media: string[], layer: string, sheet: string) => {
			for (const r of list as any as Iterable<any>) {
				if (r instanceof CSSStyleRule) {
					const sel = !parent ? r.selectorText : r.selectorText.includes("&") ? r.selectorText.replaceAll("&", `:is(${parent})`) : `:is(${parent}) ${r.selectorText}`;
					if (r.style.length) out.push({ sel, style: r.style, media: media.join(" and "), sheet, rank: rank(layer), order: out.length, utility: /(^|\.)utilities/.test(layer) });
					if (r.cssRules?.length) go(r.cssRules, sel, media, layer, sheet);
				} else if (r.constructor.name === "CSSNestedDeclarations") out.push({ sel: parent, style: r.style, media: media.join(" and "), sheet, rank: rank(layer), order: out.length, utility: /(^|\.)utilities/.test(layer) });
				else if (r instanceof CSSMediaRule) { if (matchMedia(r.conditionText).matches) go(r.cssRules, parent, /hover/.test(r.conditionText) ? media : [...media, r.conditionText], layer, sheet); }
				else if (r instanceof CSSLayerStatementRule) r.nameList.forEach((n: string) => rank(layer ? `${layer}.${n}` : n));
				else if (r instanceof CSSLayerBlockRule) go(r.cssRules, parent, media, layer ? `${layer}.${r.name}` : r.name || `anon${out.length}`, sheet);
				else if (r instanceof CSSImportRule) { try { if (r.styleSheet) go(r.styleSheet.cssRules, parent, media, r.layerName ?? layer, r.href); } catch { /* another origin */ } }
				else if (r instanceof CSSSupportsRule || r.constructor.name === "CSSScopeRule") go(r.cssRules, parent, media, layer, sheet);
			}
		};
		for (const s of document.styleSheets) { if (s.disabled) continue; try { go(s.cssRules, "", s.media.mediaText && s.media.mediaText !== "all" ? [s.media.mediaText] : [], "", (s.ownerNode as Element)?.getAttribute?.("data-vite-dev-id") ?? s.href ?? ""); } catch { /* another origin */ } }
		return rules = out;
	}
	const matches = (el: Element, sel: string) => { try { return el.matches(sel); } catch { return false; } };
	function weight(sel: string, el: Element) {
		return Math.max(...sel.split(/,(?![^(]*\))/).filter(s => matches(el, s)).map(s => {
			s = s.replace(/:where\((?:[^()]|\([^()]*\))*\)/g, "").replace(/\\./g, "x");
			return (s.match(/#[\w-]+/g)?.length ?? 0) * 1e4 + (s.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!:|is\b|not\b|has\b|before|after)[\w-]+/g)?.length ?? 0) * 100 + (s.match(/(^|[\s>+~(])[a-z][\w-]*/gi)?.length ?? 0);
		}), 0);
	}
	const strength = (r: Flat, el: Element, p: string) => (r.style.getPropertyPriority(p) ? 1e13 - r.rank * 1e6 : r.rank * 1e6) * 1e6 + weight(r.sel, el) * 1e5 + r.order;
	const named = (sel: string) => /[.#[]/.test(sel);
	const asRule = (r: Flat, prop: string): Rule => ({ selector: r.sel, media: r.media, sheet: r.sheet, value: r.style.getPropertyValue(prop), n: count(r.sel) });
	const count = (sel: string) => { try { return [...document.querySelectorAll(sel)].filter(e => !ours.has(e)).length; } catch { return 0; } };

	/** Work out where a new value for these properties belongs, and so which elements it will reach. */
	function decide(el: Element, id: string, prop: string, longs: string[], only: boolean, now: Record<string, string>, asked: Record<string, string>): StylePlan {
		const sel = `[data-r="${id}"]`, base = { tokens: [] as string[], n: 1, sel, was: now, prop: asked };
		const mark = (home: string[], how: StylePlan["how"]): StylePlan => {
			const { answer } = ask(el, { q: "where", tokens: home }), same = ask(el, { q: "same", tokens: home }).hits.filter(x => !ours.has(x)), key = `${id}-${plans.size}`;
			const plan: StylePlan = { ...base, how, tokens: home, n: Math.max(1, same.length), home: answer?.home ?? undefined, mark: key, sel: `[data-riff-same~="${key}"]` };
			spread(plan, el, same);
			return only ? { ...plan, sel } : plan;
		};
		if (longs.some(p => (el as HTMLElement).style?.getPropertyValue(p))) return mark([], "inline");
		const mine = flat().filter(r => matches(el, r.sel)), top = longs.map(p => mine.filter(r => r.style.getPropertyValue(p)).sort((a, b) => strength(b, el, p) - strength(a, el, p))[0]);
		const winners = [...new Set(top.filter(Boolean))], authored = winners.filter(r => !r.utility), utilities = winners.filter(r => r.utility);
		const broad = (r: Flat) => { const sub = r.sel.split(",").find(s => matches(el, s)) ?? r.sel; return !named(sub) || /^(\*|html|body|:root)/.test(sub.trim()); };
		const use = (r: Flat): StylePlan => { const all = count(r.sel); return { ...base, how: "rule", rule: asRule(r, prop), sel: only ? sel : r.sel, n: all }; };
		if (utilities.length && !authored.some(r => !broad(r))) {
			const tokens = [...new Set(utilities.flatMap(r => words(el.getAttribute("class")).filter(c => r.sel.includes("." + CSS.escape(c)))))];
			return mark(tokens, "class");
		}
		const exact = authored.filter(r => !broad(r));
		if (exact.length) return use(exact[0]);
		// Nothing specific sets it yet, so add it where this element's other styles live.
		const classy = mine.filter(r => !r.utility && !broad(r) && r.rank === 1e6 && !r.media && !/:(hover|focus|active|disabled)/.test(r.sel)).map(r => ({ r, n: count(r.sel) })).sort((a, b) => a.n - b.n || weight(b.r.sel, el) - weight(a.r.sel, el))[0];
		if (classy) return use(classy.r);
		if (mine.some(r => r.utility) || flat().filter(r => r.utility).length > flat().filter(r => !r.utility && /^\.[\w-]+$/.test(r.sel)).length) return mark([], "class");
		const tag = authored.find(r => r.sel.trim() === el.tagName.toLowerCase());
		return tag ? use(tag) : mark([], "none");
	}
	function spread(plan: StylePlan, el: Element, same?: Element[]) {
		if (!plan.mark) return;
		for (const x of new Set([el, ...(same ?? ask(el, { q: "same", tokens: plan.tokens }).hits)])) { const w = words(x.getAttribute("data-riff-same")); if (!w.includes(plan.mark)) x.setAttribute("data-riff-same", [...w, plan.mark].join(" ")); }
	}

	// ---- measuring what the page looks like without the overlay, inside one frame and without starting transitions
	function measure<T>(use: (bare: (on: boolean) => void) => T): T {
		quiet.disabled = false;
		try { return use(on => { preview.disabled = on; }); }
		finally { preview.disabled = false; void getComputedStyle(document.documentElement).color; void document.body.offsetWidth; quiet.disabled = true; }
	}
	const read = (el: Element, p: string) => getComputedStyle(el).getPropertyValue(p);

	// ---- drawing
	const lift = (i: Item) => {
		if (i.t === "text") { if (i.node.nodeValue === i.want) i.node.nodeValue = i.orig; }
		else if (i.t === "attr") { if (i.el.getAttribute(i.name) === i.want) put(i.el, i.name, i.orig); }
		else if (i.t === "node") i.made.forEach(m => m.remove());
	};
	const put = (el: Element, name: string, v: string | null) => { if (el.getAttribute(name) !== v) v === null ? el.removeAttribute(name) : el.setAttribute(name, v); };
	const letters = (el: Element) => (el.textContent ?? "").replace(/\s+/g, ""); // JSX drops the line breaks HTML keeps
	const who = (el: Element) => [el, ...el.querySelectorAll("*")].map(e => ["name", "href", "src", "alt", "placeholder", "aria-label", "for", "type"].map(a => e.getAttribute(a)).join()).join("|") + letters(el);
	const sig = (el: Element) => `${el.tagName}|${letters(el)}`;
	const like = (s: string) => { const [tag, t] = [s.slice(0, s.indexOf("|")), s.slice(s.indexOf("|") + 1)]; return [...document.body.getElementsByTagName(tag)].filter(e => !ours.has(e) && !e.closest("[data-riff-made]") && letters(e) === t); };
	function build(edit: Edit): Item[] {
		return edit.ops.map((op, x): Item => {
			if (op.t === "css") return { t: "loose" };
			if (!("id" in op)) return { t: "loose" };
			const el = byId(op.id);
			if (!el || op.t === "code") return { t: "loose" };
			if (op.t === "style") {
				const longs = longhands(op.css), props = Object.keys(asProps(op.css)), key = `${edit.n}|${op.id}|${op.only}|${op.state}|${props}`;
				let plan = plans.get(key);
				if (!plan || (plan.mark && !document.querySelector(`[data-riff-same~="${plan.mark}"]`))) {
					const [was, asked] = measure(bare => { bare(edit.landed); const s = getComputedStyle(el); return [Object.fromEntries(longs.map(p => [p, s.getPropertyValue(p)])), Object.fromEntries(props.map(p => [p, s.getPropertyValue(p)]))]; });
					plans.set(key, plan = decide(el, op.id, props[0] ?? "", longs, !!op.only, was, asked));
				}
				return { t: "style", el, id: op.id, sel: plan.sel, css: op.css, state: op.state, longs, plan };
			}
			if (op.t === "text") {
				const node = op.old === undefined ? own(el)[0] ?? el.appendChild(document.createTextNode("")) : texts(el).find(n => squash(n.nodeValue) === op.old);
				if (!node) return { t: "loose" };
				return { t: "text", el: node.parentElement!, node, orig: node.nodeValue!, want: /^\s*/.exec(node.nodeValue!)![0] + op.text + /\s*$/.exec(node.nodeValue!.trimStart())![0] };
			}
			if (op.t === "attr") return /^data-r/i.test(op.name) || runs(op.name, op.value ?? "") ? { t: "loose" } : { t: "attr", el, name: op.name, orig: el.getAttribute(op.name), want: op.value };
			const made: Element[] = [];
			if (op.t === "insert" || op.t === "replace") for (const c of [...new DOMParser().parseFromString(op.html, "text/html").body.children]) { harmless(c); if (c.parentNode) made.push(document.importNode(c, true)); }
			const ref = op.t === "move" || op.t === "copy" ? byId(op.ref) : undefined;
			if (op.t === "copy" && !ref) return { t: "loose" };
			if (op.t === "move" || op.t === "copy") { const c = el.cloneNode(true) as Element; for (const x of [c, ...c.querySelectorAll("[data-r]")]) { x.removeAttribute("data-r"); x.removeAttribute("id"); } made.push(c); }
			let k = 0; // new things can be pointed at and changed before they're in the source
			for (const m of made) { m.setAttribute("data-riff-made", String(edit.n)); ours.add(m); if (op.t !== "move") for (const c of [m, ...m.querySelectorAll("*")]) c.setAttribute("data-r", `a${edit.n}-${x}-${++k}`); }
			const s = op.t === "remove" || op.t === "move" ? sig(el) : made[0] ? sig(made[0]) : "";
			return { t: "node", act: op.t === "copy" ? "insert" : op.t, el: op.t === "copy" ? ref! : el, who: who(el), pos: "pos" in op ? op.pos : undefined, ref, refSig: ref && sig(ref), made, sig: s, had: s ? like(s) : [], seen: s ? like(s).length : 0 };
		});
	}
	const place = (at: Element, pos: string | undefined, nodes: Element[]) => pos === "before" ? at.before(...nodes) : pos === "after" ? at.after(...nodes) : pos === "start" ? at.prepend(...nodes) : at.append(...nodes);
	const important = (css: string) => { dummy.cssText = css; return Object.entries(asProps(css)).map(([p, v]) => `${p}:${v}!important`).join(";"); };
	const LOUD = ":not(#riff#riff#riff)"; // outranks the page's own !important rules
	let drawn = "", low = 0;
	/** Hand edits the server hasn't answered for yet. */
	const held = new Map<string, Edit>();
	function hold(key: string, ops?: Op[]) {
		if (ops) held.set(key, { n: held.get(key)?.n ?? --low, ops, saved: false, landed: false }); else if (!held.delete(key)) return;
		if (ready) draw(doc.edits);
	}
	function draw(list: Edit[]) {
		const edits = [...list, ...held.values()], css = [doc.extra];
		for (const k of [...known.values()].reverse()) if (!k.edit.landed) k.items.forEach(lift);
		// Undone changes the page still has: show the old look until its source does.
		const keep = new Set(edits.map(e => e.n));
		// When an earlier change to the same words or attribute comes, goes or differs, the later ones start from something else.
		const moved = new Map<Node, Set<string>>(), spot = (i: Item) => i.t === "text" ? [i.node, ""] as const : i.t === "attr" ? [i.el, i.name] as const : undefined;
		const touch = (i: Item) => { const s = spot(i); if (s) moved.set(s[0], (moved.get(s[0]) ?? new Set()).add(s[1])); };
		for (const [n, k] of known) if (!keep.has(n)) {
			k.items.forEach(touch);
			if (!k.edit.landed && !k.edit.saved) { known.delete(n); continue; }
			k.undoing ??= Date.now();
			for (const i of k.items) {
				if (i.t === "style" && !i.state) css.push(`:is(${i.sel})${LOUD}{${i.longs.map(p => `${p}:${i.plan.was[p]}!important`).join(";")}}`);
				else if (i.t === "text" && i.el.isConnected && i.node.nodeValue !== i.orig) i.node.nodeValue = i.orig;
				else if (i.t === "attr" && i.el.isConnected) put(i.el, i.name, i.orig);
			}
		}
		for (const e of edits) {
			let k = known.get(e.n);
			if (!k || JSON.stringify(k.edit.ops) !== JSON.stringify(e.ops)) { k?.items.forEach(touch); k = { edit: e, items: e.landed ? [] : build(e), savedAt: 0 }; known.set(e.n, k); k.items.forEach(touch); }
			else if (!k.edit.landed) for (const i of k.items) { const s = spot(i); if (s && moved.get(s[0])?.has(s[1])) { if (i.t === "text") i.orig = i.node.nodeValue!; else if (i.t === "attr") i.orig = i.el.getAttribute(i.name); } }
			// A page that loaded after the save already has it. Showing it again would hide or move whatever is there now.
			if (!painted && e.saved && !k.edit.landed && k.items.some(i => i.t === "node")) { k.items = []; k.edit.landed = true; tell({ type: "landed", n: e.n, ms: 0 }); }
			if (e.saved && !k.edit.saved || (e.saved && !k.savedAt) || document.hidden) k.savedAt = Date.now();
			k.edit = { ...e, landed: e.landed || k.edit.landed }; k.undoing = undefined;
			if (k.edit.landed) continue;
			k.items.forEach((i, x) => { const op = e.ops[x]; if (i.t === "loose" || i.t === "style" || i.el.isConnected) return;
				const now = i.t === "node" && i.act !== "insert" && "id" in op ? byId(op.id) : undefined; // something else may have taken its place and handle
				if (!(i.t === "node" && now && who(now) !== i.who)) { const n = k!.items[x] = build({ ...e, ops: [op] })[0]; if (n.t === "node" && i.t === "node") { n.seen = i.seen; n.had = i.had; } } });
			k.items.forEach((i, x) => {
				const op = e.ops[x];
				if (i.t === "style") css.push(`:is(${i.sel})${LOUD}${i.state ?? ""}{${important(i.css)}}`);
				else if (i.t === "text") i.node.nodeValue = i.want;
				else if (i.t === "attr") put(i.el, i.name, i.want);
				else if (i.t === "node") {
					if (i.act !== "insert" && i.el.isConnected) css.push(`[data-r="${i.el.getAttribute("data-r")}"]:not([data-riff-made])${LOUD}{display:none!important}`);
					const id = i.act === "remove" && i.el.id; if (id) css.push(`nav a[href$="#${CSS.escape(id)}"]${LOUD}{display:none!important}`); // the way to it goes too
					if (i.act === "insert") place(i.el, i.pos, i.made); else if (i.act === "replace") i.el.after(...i.made); else if (i.ref) place(i.ref, i.pos, i.made);
				} else if (op.t === "css") css.push(loud(op.css));
			});
		}
		const sheet = css.join("\n");
		if (sheet !== drawn) preview.replaceSync(drawn = sheet);
		watch.takeRecords();
		poll();
		if (edits.some(e => !e.landed && e.ops.some(o => o.t === "insert" || o.t === "replace"))) later();
	}
	function loud(css: string) {
		const s = new CSSStyleSheet(); try { s.replaceSync(css); } catch { return ""; }
		const go = (l: CSSRuleList): string => [...l].map((r: any) => r instanceof CSSStyleRule ? `${/^(:root|html)$/.test(r.selectorText) ? r.selectorText : `:is(${r.selectorText.replace(/::?(before|after|hover|focus|active)[\w-]*/g, "")})`}${LOUD}${/::?(before|after|hover|focus|active)[\w-]*/.exec(r.selectorText)?.[0] ?? ""}{${[...r.style].map(p => `${p}:${r.style.getPropertyValue(p)}!important`).join(";")}}` : r instanceof CSSMediaRule ? `@media ${r.conditionText}{${go(r.cssRules)}}` : r.cssText).join("\n");
		return go(s.cssRules);
	}

	// ---- handing over to the real thing
	function landedItem(i: Item): boolean {
		if (i.t === "text") { const now = ask(i.el, { q: "now" }).answer; return squash(now ? now.text || i.truth || i.orig : i.truth ?? i.orig) === squash(i.want); }
		if (i.t === "attr") { const now = ask(i.el, { q: "now", attr: i.name }).answer; return (now ? now.attr === null ? null : String(now.attr) : i.truth === undefined ? i.orig : i.truth) === i.want; }
		if (i.t !== "node") return true;
		const all = like(i.sig);
		if (i.act === "remove") return !i.el.isConnected || all.length < i.seen || who(i.el) !== i.who; // a framework may reuse the element for what came after it
		if (i.act === "move") {
			const real = (x: Element | null, d: "previousElementSibling" | "nextElementSibling") => { while (x && ours.has(x)) x = x[d]; return x; }, is = (x: Element | null) => !!x && sig(x) === i.sig;
			if (i.pos === "before" || i.pos === "after") return like(i.refSig!).some(ref => is(i.pos === "before" ? real(ref.previousElementSibling, "previousElementSibling") : real(ref.nextElementSibling, "nextElementSibling")));
			return !i.ref?.isConnected || is(i.pos === "start" ? real(i.ref.firstElementChild, "nextElementSibling") : real(i.ref.lastElementChild, "previousElementSibling"));
		}
		return all.length > i.seen || (i.act === "replace" && i.el.isConnected && sig(i.el) === i.sig);
	}
	/** Compare the bare page with the overlay, for every change that should have arrived. All of it happens between two frames. */
	function check() {
		const waiting = [...known.values()].filter(k => k.undoing || (k.edit.saved && !k.edit.landed));
		if (!waiting.length) return;
		const wrong = new Map<Known, string[]>(), note = (k: Known, s: string) => wrong.get(k)?.push(s) ?? wrong.set(k, [s]);
		measure(bare => {
			const styles: { k: Known; el: Element; props: string[]; name: string; as?: Element }[] = waiting.flatMap(k => k.items.flatMap((i, x) => {
				const op = k.edit.ops[x];
				if (i.t === "style") { const el = i.el?.isConnected ? i.el : byId(i.id); return el && !i.state && !el.closest("[data-riff-made]") ? [{ k, el, props: i.longs, name: "" }] : []; }
				if (op?.t !== "css" || k.undoing) return [];
				const m = /^\s*([^{}@]+)\{([^{}]*)\}/.exec(op.css); if (!m || /:(hover|focus|active)|::/.test(m[1])) return [];
				let el: Element | null = null; try { el = document.querySelector(m[1]); } catch { /* not a selector */ }
				return el ? [{ k, el, props: Object.keys(asProps(m[2])), name: m[1].trim() + " " }] : [];
			}));
			// Something new is right when the real one looks like its stand-in did.
			const looks = ["display", "color", "background-color", "font-size", "font-weight", "padding-top", "padding-left", "border-top-left-radius"], later = JSON.stringify(waiting.length ? doc.edits.filter(e => !e.landed).map(e => e.ops) : []);
			for (const k of waiting) if (!k.undoing) for (const i of k.items) if (i.t === "node" && i.made.length && i.act !== "move" && !later.includes(`"id":"a${k.edit.n}-`)) {
				const real = real1(i); if (!real) continue;
				const pair = (m: Element, r: Element) => { styles.push({ k, el: r, props: looks, name: `the new <${r.localName}>'s `, as: m }); [...m.children].forEach((c, j) => { if (r.children[j]?.tagName === c.tagName && styles.length < 60) pair(c, r.children[j]); }); };
				i.made.forEach((m, j) => { let r: Element | null = real; while (j-- && r) r = r.nextElementSibling; if (r?.tagName === m.tagName) pair(m, r); });
			}
			const want = styles.map(s => s.props.map(p => read(s.as ?? s.el, p)));
			bare(true);
			styles.forEach((s, i) => s.props.forEach((p, j) => { const got = read(s.el, p); if (got !== want[i][j]) note(s.k, `${s.name}${p} is ${got}, should be ${want[i][j]}`); }));
		});
		let done = false;
		for (const k of waiting) {
			if (k.undoing) {
				const back = k.items.every(i => i.t === "text" ? !i.el.isConnected || squash(ask(i.el, { q: "now" }).answer?.text ?? i.truth ?? i.orig) === squash(i.orig) : true);
				if ((!wrong.has(k) && back) || Date.now() - k.undoing > 8000) { known.delete(k.edit.n); done = true; }
				continue;
			}
			k.items.forEach(i => { if (i.t !== "style" && i.t !== "loose" && !landedItem(i)) note(k, i.t === "text" ? `the words should be “${squash(i.want)}”` : i.t === "attr" ? `${i.name} should be ${i.want ?? "gone"}` : i.act === "remove" ? "the element is still there" : i.act === "move" ? "the element hasn't moved" : "the new element isn't there"); });
			if (!wrong.has(k)) { k.edit.landed = true; done = true; for (const i of k.items) if (i.t === "node") arrived(i); tell({ type: "landed", n: k.edit.n, ms: Date.now() - k.savedAt }); }
			else if (Date.now() - k.savedAt > 7000) { k.savedAt = Date.now(); tell({ type: "missed", n: k.edit.n, what: wrong.get(k)!.slice(0, 4).join("; ") }); }
		}
		if (done) draw(doc.edits);
	}
	const real1 = (i: Item & { t: "node" }) => i.act === "insert" || i.act === "replace" ? (all => all.find(e => e.parentElement === (/^(start|end)$/.test(i.pos ?? "") ? i.el : i.el.parentElement)) ?? all[0])(like(i.sig).filter(e => !i.had.includes(e))) ?? (sig(i.el) === i.sig ? i.el : undefined) : undefined;
	/** The real thing is here. It takes over the handles of its stand-in, so pins and later changes stay on it. */
	function arrived(i: Item & { t: "node" }) {
		const real = real1(i);
		const hand = (from: Element, to: Element) => { to.setAttribute("data-r", from.getAttribute("data-r")!); [...from.children].forEach((c, j) => { if (to.children[j]?.tagName === c.tagName) hand(c, to.children[j]); }); };
		if (real) for (let j = 0, at: Element | null = real; j < i.made.length && at; j++, at = at.nextElementSibling) if (at.tagName === i.made[j].tagName) hand(i.made[j], at);
		i.made.forEach(m => m.remove());
	}
	let checkedAt = 0;
	function soon() { if (Date.now() - checkedAt > 60) { checkedAt = Date.now(); check(); } }
	function poll() { if (polling || ![...known.values()].some(k => k.undoing || (k.edit.saved && !k.edit.landed))) return; polling = window.setTimeout(() => { polling = 0; rules = undefined; check(); poll(); }, 250); }

	// Runs after the page changes and before it's painted, so a redraw never shows without the overlay, or twice.
	const watch = new MutationObserver(list => {
		const real = list.filter(m => !(m.target as Element).closest?.("riff-marks,riff-bar") && !([...m.addedNodes, ...m.removedNodes].length && [...m.addedNodes, ...m.removedNodes].every(n => ours.has(n) || /^RIFF-/.test(n.nodeName))));
		if (!real.length || !ready) return;
		const styles = real.some(m => /^(STYLE|LINK|HEAD)$/.test(m.target.nodeName) || m.target.parentNode?.nodeName === "STYLE");
		if (styles) rules = undefined;
		if (real.some(m => m.type === "childList" && m.addedNodes.length)) { stamp(); for (const k of known.values()) if (!k.edit.landed) for (const i of k.items) if (i.t === "style" && i.plan.mark) { const el = i.el?.isConnected ? i.el : byId(i.id); if (el) { i.el = el; spread(i.plan, el); } } }
		// A framework set these words itself, in the same text node or a new one: that's what the source says now.
		for (const k of known.values()) for (const i of k.items) if (i.t === "text" && i.el.isConnected) {
			if (!i.node.isConnected && own(i.el)[0]) { i.node = own(i.el)[0]; i.truth = i.node.nodeValue!; }
			else if (real.some(m => m.type === "characterData" && m.target === i.node)) i.truth = i.node.nodeValue!;
		}
		if (known.size) { if (pendingLift()) draw(doc.edits); checkedAt = 0; soon(); }
		later();
	});
	const pendingLift = () => [...known.values()].some(k => !k.edit.landed || k.undoing);
	const LOOK = { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "style", "href", "src", "hidden", "open", "aria-expanded"] };
	document.addEventListener("load", e => { if ((e.target as Element)?.nodeName === "LINK") { rules = undefined; checkedAt = 0; soon(); } }, true);
	// Errors the page had before a change say nothing about the change.
	const errors = new Set<string>();
	addEventListener("riff-broke", e => { const what = String((e as CustomEvent).detail).slice(0, 600), fresh = !errors.has(what) || !what.startsWith("while running"); errors.add(what); if (fresh) tell({ type: "broke", what }); });
	addEventListener("riff-reload", () => { void morph(); });

	// ---- sites without a framework: update the page in place from its new source, keeping everything else as it is
	// Astro writes each element's place in the source onto it, and its own toolbar removes that again. Read it from the HTML.
	const spots = new WeakMap<Element, Spot>();
	async function fetchPage() {
		const d = new DOMParser().parseFromString(await (await fetch(location.href, { cache: "no-store" })).text(), "text/html");
		for (const el of d.querySelectorAll("[data-astro-source-file]")) { const [line, col] = (el.getAttribute("data-astro-source-loc") ?? "").split(":"); spots.set(el, { file: el.getAttribute("data-astro-source-file")!, line: +line, col: +col }); el.removeAttribute("data-astro-source-file"); el.removeAttribute("data-astro-source-loc"); }
		return d;
	}
	function adopt(from: Element, to: Element) {
		const s = spots.get(from); if (s) spots.set(to, s);
		const kids = [...to.children].filter(c => !ours.has(c));
		[...from.children].forEach((c, i) => { if (kids[i]?.nodeName === c.nodeName) adopt(c, kids[i]); });
	}
	/** Astro and Vue mark everything a component wrote with the name its own styles use, and Vite says which file those came from.
	 *  That's all there is when a project has turned Astro's toolbar off, since the places above go with it. */
	function scoped(el: Element): Spot | undefined {
		const name = el.getAttributeNames().find(n => /^data-(astro-cid|v)-/.test(n)), s = name && [...document.querySelectorAll("style[data-vite-dev-id]")].find(s => s.textContent!.includes(`[${name}]`));
		return s ? { file: s.getAttribute("data-vite-dev-id")!.replace(/\?.*/, "") } : undefined;
	}
	const fresh = (n: Node) => { const c = document.importNode(n, true); if (n.nodeType === 1) adopt(n as Element, c as Element); return c; };
	/** New markup may have been steered by the page's own text, and this is the real site, so nothing in it may run. */
	function runs(name: string, value: string) {
		return /^(?:on|srcdoc$)/i.test(name) || /(?:href|src|action|data|to|from|values)$/i.test(name) && value.replace(/[\t\n\r]/g, "").split(";").some(v => /^[\s\0-\x1f]*(?:javascript:|vbscript:|data:(?:text\/(?:html|xml)|application\/|image\/svg))/i.test(v));
	}
	function harmless(root: Element) {
		for (const e of [root, ...root.querySelectorAll("*")]) {
			if (/^(?:script|base|meta|object|embed|iframe|frame|animate|set)$/i.test(e.localName)) { e.remove(); continue; }
			for (const { name, value } of [...e.attributes]) if (runs(name, value)) e.removeAttribute(name);
			if (e instanceof HTMLTemplateElement) for (const c of [...e.content.children]) harmless(c);
		}
	}
	const links = () => [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].filter(l => URL.parse(l.href)?.origin === location.origin && !l.dataset.riffOld);
	const cssText = async () => new Map(await Promise.all(links().map(async l => [l.href.replace(/[?&]riff=\d+/, ""), await (await fetch(l.href, { cache: "no-store" })).text()] as const)));
	let morphing: Promise<void> | undefined, again = false;
	function morph(): Promise<void> { if (morphing) { again = true; return morphing; } return morphing = (async () => { try { do { again = false; await update(); } while (again); } catch (e) { console.warn("Riff:", e); } finally { morphing = undefined; } })(); }
	async function update() {
		const page = await fetchPage(), old = base;
		if (!old) return;
		const code = (d: Document) => [...d.querySelectorAll("script")].map(s => (s.getAttribute("src") ?? "").replace(/[?&](v|t)=[^&]*/g, "") + (/__astro_dev_toolbar__/.test(s.textContent!) ? "" : s.textContent)).join("\n");
		if (code(old) !== code(page)) return location.reload();
		if (!hot) {
			const texts = await cssText();
			await Promise.all(links().map(l => { const url = l.href.replace(/[?&]riff=\d+/, ""); if (texts.get(url) === sheetText?.get(url)) return; return new Promise<void>(ok => { const n = l.cloneNode() as HTMLLinkElement; n.href = url + (url.includes("?") ? "&" : "?") + "riff=" + Date.now(); l.dataset.riffOld = "1"; n.onload = n.onerror = () => { l.remove(); ok(); }; l.after(n); }); }));
			sheetText = texts;
		}
		for (const k of [...known.values()].reverse()) if (!k.edit.landed) k.items.forEach(lift);
		const a = [...old.head.querySelectorAll("style")], b = [...page.head.querySelectorAll("style")], live = [...document.head.querySelectorAll("style")];
		b.forEach((s, i) => { const id = s.getAttribute("data-vite-dev-id"), at = id ? live.find(x => x.getAttribute("data-vite-dev-id") === id) : live[i]; if (at && a[i]?.textContent !== s.textContent && at.textContent !== s.textContent) at.textContent = s.textContent; });
		if (old.title !== page.title) document.title = page.title;
		patch(old.body, page.body, document.body);
		base = page; rules = undefined;
		for (const k of known.values()) for (const i of k.items) { if (i.t === "text") i.truth = i.orig = i.node.nodeValue === i.want ? i.want : i.node.isConnected ? i.node.nodeValue! : i.orig; else if (i.t === "attr") { i.truth = i.el.getAttribute(i.name); } }
		stamp(); draw(doc.edits); check(); later();
	}
	function patch(o: Element, n: Element, l: Element) {
		if (o.isEqualNode(n)) return adopt(n, l);
		const at = spots.get(n); if (at) spots.set(l, at);
		for (const { name } of [...o.attributes, ...n.attributes]) if (o.getAttribute(name) !== n.getAttribute(name)) put(l, name, n.getAttribute(name));
		const oc = [...o.childNodes], nc = [...n.childNodes], lc = [...l.childNodes].filter(c => !ours.has(c) && !/^RIFF-/.test(c.nodeName)), kin = (a?: Node, b?: Node) => !!a && !!b && a.nodeName === b.nodeName;
		if (!oc.every((c, i) => kin(c, lc[i]))) { l.replaceChildren(...nc.map(fresh)); return; } // the page's own script rebuilt this part
		let s = 0, e = 0;
		while (s < oc.length && s < nc.length && oc[s].isEqualNode(nc[s])) s++;
		while (e < oc.length - s && e < nc.length - s && oc[oc.length - 1 - e].isEqualNode(nc[nc.length - 1 - e])) e++;
		const keep = (from: Node, to: Node) => { if (from.nodeType === 1) adopt(from as Element, to as Element); };
		for (let i = 0; i < s; i++) keep(nc[i], lc[i]);
		for (let i = 1; i <= e; i++) keep(nc[nc.length - i], lc[oc.length - i]);
		// Reuse what's there: the very same node wherever it went, then one of the same kind, and only then something new.
		const om = oc.slice(s, oc.length - e), end = lc[oc.length - e] ?? null, left = new Set(om.keys()), take = (f: (c: Node) => boolean) => { for (const i of left) if (f(om[i])) { left.delete(i); return i; } };
		const nm = nc.slice(s, nc.length - e), same = nm.map(c => take(x => x.isEqualNode(c)));
		const now = nm.map((c, i) => {
			const j = same[i] ?? take(x => kin(x, c) && (c.nodeType !== 1 || (x as Element).className === (c as Element).className)) ?? (om.length === nm.length ? take(x => kin(x, c)) : undefined);
			if (j === undefined) return fresh(c);
			const at = lc[s + j];
			if (c.nodeType === 1) patch(om[j] as Element, c as Element, at as Element); else if (at.nodeValue !== c.nodeValue) at.nodeValue = c.nodeValue;
			return at;
		});
		for (const j of left) lc[s + j].remove();
		let next: Node | null = end;
		for (const n of now.reverse()) { if (n.parentNode !== l || n.nextSibling !== next) l.insertBefore(n, next); next = n; }
	}
	/** After a save, a framework redraws by itself. Anything else needs a nudge. */
	function refresh() { if (kind) return; if (hot) ask(document, { q: "soft", ms: 5000 }); else void morph(); }

	// ---- what Astra and the source writer get to know
	const strip = (html: string) => html.replace(/ data-(r|riff-same|riff-made|astro-source-(file|loc))="[^"]*"/g, "");
	function fact(el: Element, deep = true): Fact {
		const a = ask(el, { q: "where", tokens: [], counts: deep }).answer ?? {}, cls = el.getAttribute("class") ?? "", same = [...document.getElementsByTagName(el.tagName)].filter(e => !ours.has(e) && (e.getAttribute("class") ?? "") === cls);
		return { id: el.getAttribute("data-r") ?? "", tag: el.tagName.toLowerCase(), cls, text: squash(el.textContent).slice(0, 300), html: strip(el.outerHTML).slice(0, 2000), url: location.href, nth: [same.indexOf(el), same.length],
			at: a.at ?? spots.get(el) ?? scoped(el), chain: Array.isArray(a.chain) ? a.chain : [], ...(deep && el.parentElement && { parent: fact(el.parentElement, false) }) };
	}
	function facts(n: number, ops: Op[]): OpFact[] {
		const same = JSON.stringify(ops);
		for (const [key, h] of held) if (JSON.stringify(h.ops) === same) held.delete(key); // this is that edit, arriving
		if (JSON.stringify(known.get(n)?.edit.ops) !== JSON.stringify(ops)) { const at = doc.edits.findIndex(e => e.n > n), rest = doc.edits.filter(e => e.n !== n); rest.splice(at < 0 ? rest.length : rest.findIndex(e => e.n > n), 0, { n, ops, saved: false, landed: false }); draw(rest); } // asked before the edit itself arrived
		const k = known.get(n);
		// The source knows the page from before this change and the ones after it, so take those off, newest first, and put back exactly what was there.
		const age = (k: Known) => k.edit.n < 0 ? 1e9 - k.edit.n : k.edit.n;
		const later = [...known.values()].filter(x => !x.edit.landed && !x.undoing && age(x) >= n).sort((a, b) => age(b) - age(a)).flatMap(x => [...x.items].reverse()).filter(i => i.t === "attr" || i.t === "text");
		const back = later.map(i => i.t === "attr" ? [i.el, i.name, i.el.getAttribute(i.name)] as const : i.t === "text" ? [i.node, i.node.nodeValue] as const : undefined!);
		later.forEach(lift);
		try { return ops.map((op, x): OpFact => {
			const i = k?.items[x];
			if (op.t === "css") { const name = /(--[\w-]+)\s*:/.exec(op.css)?.[1], mine = name ? flat().filter(r => r.style.getPropertyValue(name) && matches(document.documentElement, r.sel)).sort((a, b) => strength(b, document.documentElement, name) - strength(a, document.documentElement, name))[0] : undefined; return { n: 0, token: mine && asRule(mine, name!) }; }
			const el = "id" in op ? (op.t !== "copy" && i && "el" in i && i.el) || byId(op.id) : undefined;
			if (!el) return { n: 0 };
			const f = fact(el), made = el.closest("[data-riff-made]");
			if (made) return { el: f, n: 1, after: Number(made.getAttribute("data-riff-made")) };
			if (i?.t === "style") return { el: f, n: i.plan.n, style: { how: i.plan.how, rule: i.plan.rule, tokens: i.plan.tokens, home: i.plan.home, from: JSON.stringify(i.plan.prop) } };
			const spot = JSON.stringify(spots.get(el)), n = Math.max(1, spot ? [...document.getElementsByTagName(el.tagName)].filter(e => JSON.stringify(spots.get(e)) === spot).length : ask(el, { q: "same", tokens: [] }).hits.length);
			if (i?.t === "text") return { el: f, n, from: i.orig };
			if (i?.t === "attr") return { el: f, n, from: i.orig ?? "", style: { how: "class", tokens: words(i.orig), home: ask(el, { q: "where", tokens: words(i.orig).slice(0, 1) }).answer?.home, from: "{}" } };
			return { el: f, n, ref: op.t === "move" || op.t === "copy" ? (r => r && fact(r))(byId(op.ref)) : undefined };
		}); } finally {
			for (const x of back) if (x.length === 3) put(...x); else x[0].nodeValue = x[1];
			watch.takeRecords();
		}
	}
	function outline() {
		if (document.hidden) return;
		const out: string[] = [], near = (r: DOMRect) => r.bottom > -innerHeight * .5 && r.top < innerHeight * 1.5;
		let size = 0;
		const attrs = (el: Element) => ["class", "href", "src", "srcset", "type", "placeholder", "alt", "aria-label", "name"].flatMap(a => { const v = el.getAttribute(a); return v ? [`${a}="${v.replace(/"/g, "'").replace(a === "src" ? /[?#].*|(?<=^data:).*/s : "", "").slice(0, a === "class" ? 260 : a === "srcset" ? 12 : 80)}"`] : []; }).join(" ");
		const go = (el: Element, depth: number, on: boolean) => {
			for (const c of el.children) {
				if (SKIP.test(c.tagName) || size > 34_000) continue;
				const r = c.getBoundingClientRect(), here = near(r) && (r.width > 0 || c.children.length > 0), id = c.getAttribute("data-r"), text = own(c).map(t => squash(t.nodeValue)).join(" ").slice(0, here ? 160 : 60);
				if (!id || (r.width === 0 && r.height === 0 && getComputedStyle(c).display === "none")) continue;
				if (here || /^(H[1-6]|SECTION|HEADER|FOOTER|NAV|MAIN|FORM|BUTTON|ARTICLE)$/.test(c.tagName)) { const line = `${" ".repeat(Math.min(depth, 12))}<${c.tagName.toLowerCase()} @${id}${attrs(c) && " " + attrs(c)}>${text}${here ? "" : " (off screen)"}`; out.push(line); size += line.length; }
				if (c.tagName.toLowerCase() !== "svg") go(c, depth + 1, here);
			}
		};
		go(document.body, 0, true);
		const widths = new Set<string>(), rules = (l: CSSRuleList) => { for (const r of l) { if (r instanceof CSSMediaRule && /max-width|width *</.test(r.conditionText)) widths.add(r.conditionText); if ("cssRules" in r && !(r instanceof CSSStyleRule)) rules(r.cssRules as CSSRuleList); } };
		for (const s of document.styleSheets) try { rules(s.cssRules); } catch { /* another site's */ }
		if (widths.size) out.push(`Phone and tablet breakpoints it uses: ${[...widths].slice(0, 8).join(", ")}`);
		tell({ type: "outline", url: location.href, text: out.join("\n") });
	}
	// Riff works on the tab they're using, which may not be the only one open on this site.
	const here = () => { if (ready && !document.hidden) { tell({ type: "here" }); later(); } };
	document.addEventListener("visibilitychange", here); addEventListener("focus", here);
	function later() { if (outlined) return; outlined = window.setTimeout(() => { outlined = 0; stamp(); outline(); }, 350); }

	// ---- start
	async function begin() {
		await null; // whoever attached this needs to have it before it says it's ready
		if (document.readyState !== "complete") await new Promise(ok => addEventListener("load", ok, { once: true }));
		for (let i = 0; i < 100; i++) { const p = ask(document.documentElement, { q: "page" }).answer; kind = p?.kind ?? ""; hot = !!p?.hot; if (!p?.waiting) break; await new Promise(ok => setTimeout(ok, 100)); }
		document.adoptedStyleSheets = [...document.adoptedStyleSheets, preview, quiet];
		if (!kind) { [base, sheetText] = await Promise.all([fetchPage(), hot ? new Map() : cssText()]); adopt(base.body, document.body); }
		ready = true; stamp(); onReady();
		watch.observe(document.documentElement, LOOK);
		document.addEventListener("visibilitychange", later);
		(window as any).navigation?.addEventListener("currententrychange", later); // another record, even if nothing on the page moves
		addEventListener("scroll", later, { passive: true, capture: true });
		draw(doc.edits); outline();
	}
	void begin();

	return {
		/** The overlay's stylesheet has to survive pages that replace the list. */
		paint(d: Doc) {
			const before = new Set(doc.edits.filter(e => e.saved).map(e => e.n)); doc = d;
			if (!ready) return;
			if (!document.adoptedStyleSheets.includes(preview)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, preview, quiet];
			draw(d.edits); painted = true;
			if (d.edits.some(e => e.saved && !e.landed && !before.has(e.n))) { refresh(); check(); }
		},
		/** True when the message was for the site. */
		receive(m: any): boolean {
			if (m.type === "look") { here(); later(); } // Riff just connected, and hasn't seen the page
			else if (m.type === "query") {
				// Only the tab the handles came from is asked, even if they've gone to another since.
				if (m.what === "facts") tell({ type: "reply", ask: m.ask, facts: facts(m.n, m.ops) });
				else if (m.what === "where") { const el = byId(m.id); tell({ type: "reply", ask: m.ask, el: el && fact(el) }); }
				else return false;
			} else if (m.type === "site") {
				if (m.state === "undone") refresh();
				else if (m.state === "stuck") { known.delete(m.n); draw(doc.edits); }
				else return false;
			} else return false;
			return true;
		},
		/** Show a hand edit at once, under a name of its own, or take it off again. */
		hold,
		/** Every element made by the same code as this one, itself included. */
		same: (el: Element) => [...new Set([el, ...ask(el, { q: "same", tokens: [] }).hits])].filter(e => !ours.has(e)),
		/** Whether the site brings a saved change to every open copy of itself. */
		get hot() { return hot || !!kind; },
		sheets: [preview, quiet],
		/** Take everything off again. */
		stop() { watch.disconnect(); for (const k of known.values()) if (!k.edit.landed) k.items.forEach(lift); document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== preview && s !== quiet); },
		/** "10px → 12px · 6 places" for the note beside the change. */
		note(target: string, prop: string): { from?: string; n: number } {
			for (const k of [...known.values()].reverse()) for (const i of k.items) if (i.t === "style" && `@${i.id}` === target) return { from: i.plan.prop[prop.replace(/^:\S+ /, "")], n: i.plan.n * (i.sel.startsWith("[data-r=") && i.plan.n > 1 ? 0 : 1) || 1 };
			return { n: 1 };
		},
		describe(el: Element) {
			const a = ask(el, { q: "where", tokens: [] }).answer, rs = flat().filter(r => !r.utility && named(r.sel) && matches(el, r.sel)).slice(-4).map(r => `${r.sel} { ${r.style.cssText.slice(0, 160)} } (${count(r.sel)} here)`), n = ask(el, { q: "same", tokens: [] }).hits.length;
			return `${n > 1 ? ` x${n}.` : ""}${a?.chain?.[0]?.name ? ` Rendered by ${a.chain.map((c: Spot) => c.name).filter(Boolean).slice(0, 3).join(" < ")}.` : ""}${rs.length ? ` Rules: ${rs.join(" ")}` : ""}`;
		},
	};
}
function asProps(css: string): Record<string, string> { const out: Record<string, string> = {}; for (const m of css.matchAll(/([\w-]+)\s*:\s*((?:[^;()]|\((?:[^()]|\([^()]*\))*\))+)/g)) out[m[1]] = m[2].trim().replace(/\s*!important$/, ""); return out; }
