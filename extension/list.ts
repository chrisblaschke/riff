// What this page can do: its named controls, hidden ones too, and what's in its closed dropdowns. Reads only names, never what he typed or the page's text,
// and changes nothing until Riff asks for a press. Put into a page only while Riff listens. The first read is whole. After that only what changed is read.
type Item = { id: string; n: string; r?: string; in?: string; of?: string; by?: string; off?: true; on?: true; open?: true; hidden?: true; range?: [number, number]; submit?: true; unread?: true; from?: string };
type Peeked = { i: number; items: string[] };
const box = globalThis as { riffList?: (on: boolean) => void };

if (!box.riffList) {
	const CONTROLS = "a[href],button,input:not([type=hidden]),select,textarea,summary,[contenteditable=''],[contenteditable=true]," + ["button", "link", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "checkbox", "switch", "radio", "combobox", "textbox", "searchbox", "slider"].map(r => `[role=${r}]`).join();
	/** Also asked for in the page's own world, so the order has to be the same there. */
	const OPENERS = "[aria-haspopup]:not([aria-haspopup=false]):not([aria-haspopup=dialog]),[role=combobox],[aria-expanded][aria-controls]";
	const WATCH = ["aria-label", "aria-labelledby", "aria-expanded", "aria-checked", "aria-selected", "aria-pressed", "aria-disabled", "aria-haspopup", "aria-controls", "aria-hidden", "aria-valuemin", "aria-valuemax", "disabled", "hidden", "open", "title", "role", "href", "placeholder"];
	const ids = new WeakMap<Element, string>(), inside = new WeakMap<Element, string[]>(), live = new Map<string, { at: WeakRef<Element>; said: string }>();
	// From a different number after each load, so an ID from before never means something else now.
	// A tab can navigate twice in one second. Don't recycle the previous document's handles.
	let n = crypto.getRandomValues(new Uint32Array(1))[0] * 100_000, on = false, dirty = false, changed = new Set<Element>(), timer: ReturnType<typeof setTimeout> | undefined, checked = 0, asked = -Infinity;
	const tidy = (s?: string | null) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, 90);
	const id = (e: Element) => { let i = ids.get(e); if (!i) ids.set(e, i = String(++n)); return i; };
	const byId = (e: Element, list: string | null) => (list ?? "").split(/\s+/).filter(Boolean).map(x => (e.getRootNode() as Document).getElementById?.(x)).filter(x => !!x);
	const writes = (e: Element) => e.matches("input:not([type=button]):not([type=submit]):not([type=reset]):not([type=checkbox]):not([type=radio]):not([type=image]):not([type=range]),textarea,[contenteditable=''],[contenteditable=true],[role=textbox],[role=searchbox]");
	const shown = (e: Element) => e.checkVisibility();

	/** Words from an ID or an icon's class, for something nobody named. */
	function code(e: Element) {
		const icon = e.querySelector("svg,i,use,[data-icon]"), from = [e.getAttribute("data-testid"), e.getAttribute("name"), icon?.getAttribute("data-icon"), icon?.querySelector("use")?.getAttribute("href")?.split("#")[1],
			...[...icon?.classList ?? []].filter(c => /[a-z]-[a-z]/.test(c)).map(c => c.replace(/^\w+-/, "")), e.id];
		for (const s of from) { const w = (s ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[^A-Za-z]+/g, " ").toLowerCase().split(" ").filter(x => x.length > 2 && /[aeiouy]/.test(x) && !/^(?:btn|button|icon|svg|the|radix|headlessui|mui|css)$/.test(x)); if (w.length && w.length < 7 && !/\d{3}/.test(s!)) return w.join(" "); }
		return "";
	}
	function name(e: Element): [string, string?] {
		const typed = writes(e), input = e as HTMLInputElement;
		const n = tidy(byId(e, e.getAttribute("aria-labelledby")).map(x => writes(x) ? "" : x.textContent).join(" ")) || tidy(e.getAttribute("aria-label")) || tidy(input.labels?.[0] && [...input.labels[0].childNodes].filter(x => x !== e).map(x => x.nodeName === "SELECT" || x.nodeName === "TEXTAREA" ? "" : x.textContent).join(" "))
			|| (/^(?:submit|button|reset)$/.test(input.type) && e.localName === "input" ? tidy(input.value) || (input.type === "submit" ? "Submit" : "") : "") || (typed || e.localName === "select" ? "" : tidy(e.textContent?.slice(0, 400))) || tidy(e.querySelector("img[alt]:not([alt=''])")?.getAttribute("alt")) || tidy(e.querySelector("svg title")?.textContent) || tidy(e.getAttribute("title"));
		if (n) return [n];
		const hint = tidy(e.getAttribute("placeholder") || e.getAttribute("data-placeholder") || e.getAttribute("aria-placeholder")); if (hint) return [hint, "placeholder"];
		const c = code(e); return c ? [c, "name in its code"] : [""];
	}
	const ROLES: Record<string, string> = { a: "Link", summary: "DisclosureTriangle", select: "PopUpButton", range: "Slider", textarea: "TextArea", link: "Link", tab: "Tab", checkbox: "CheckBox", switch: "Switch", radio: "RadioButton", combobox: "PopUpButton", textbox: "TextField", searchbox: "SearchField", slider: "Slider", option: "Option" };
	function role(e: Element) {
		const r = e.getAttribute("role") ?? "", type = (e as HTMLInputElement).type;
		return r.startsWith("menuitem") ? "MenuItem" : e.matches(OPENERS) ? "PopUpButton" : ROLES[r] ?? (e.localName === "input" ? ROLES[type] ?? (writes(e) ? "TextField" : "Button") : ROLES[e.localName] ?? (writes(e) ? "TextField" : "Button"));
	}
	/** Where a slider is, and how far it goes. The page's own number, whatever it's of. */
	function range(e: Element) {
		const i = e as HTMLInputElement, own = e.localName === "input" && i.type === "range", num = (a: string, or: number) => { const s = own ? i.getAttribute(a) : e.getAttribute("aria-value" + a); return s?.trim() && Number.isFinite(+s) ? +s : or; };
		return { own, at: own ? +i.value : num("now", NaN), lo: num("min", 0), hi: num("max", 100) };
	}
	/** Kept for one reading only, as most things in a page share them. */
	let places = new Map<Element, string | undefined>(), openers = new Map<string, Element>();
	function gather() {
		places = new Map(); openers = new Map();
		for (const o of document.querySelectorAll("[aria-controls],[popovertarget],[aria-owns],[data-bs-target],[data-target]")) if (opensIt(o)) for (const a of ["aria-controls", "popovertarget", "aria-owns", "data-bs-target", "data-target"])
			for (const i of (o.getAttribute(a) ?? "").split(/\s+/)) if (i && !openers.has(i.replace(/^#/, ""))) openers.set(i.replace(/^#/, ""), o);
	}
	/** The named thing around it: a dialog, a toolbar, a section by its heading. */
	function place(e: Element) { const p = e.parentElement; if (!p) return; if (!places.has(p)) places.set(p, around(e)); return places.get(p); }
	function around(e: Element) {
		for (let p = e.parentElement, i = 0; p && i < 12; p = p.parentElement, i++) {
			const label = tidy(p.getAttribute("aria-label")) || tidy(byId(p, p.getAttribute("aria-labelledby")).map(x => x.textContent).join(" "));
			if (label) return label.slice(0, 50);
			if (p.matches("section,dialog,article,aside,fieldset,[role=dialog]")) { const h = tidy(p.querySelector("h1,h2,h3,h4,legend")?.textContent); if (h) return h.slice(0, 50); }
		}
	}
	const opensIt = (e: Element | null): e is Element => !!e && e.matches("button,summary,[role=button],[aria-haspopup],[aria-expanded],[role=combobox],a");
	/** What has to be opened to see it. */
	function opener(e: Element): Element | undefined {
		for (let p: Element | null = e, i = 0; p && i < 15; p = p.parentElement, i++) {
			if (p.localName === "details" && !(p as HTMLDetailsElement).open && e.localName !== "summary") return p.querySelector("summary") ?? undefined;
			if (p.id) { const o = openers.get(p.id); if (o && !p.contains(o)) return o; }
			if (p.matches("[role=menu],[role=listbox]")) { const o = byId(p, p.getAttribute("aria-labelledby"))[0]; if (opensIt(o ?? null)) return o; }
			const before = p.previousElementSibling; if (before?.matches("[aria-haspopup]:not([aria-haspopup=false]),[aria-expanded=false]")) return before;
		}
	}
	function items(e: Element): Item[] {
		const [n, from] = name(e); if (!n) return [];
		const i = id(e), r = role(e), where = place(e), hidden = !shown(e), by = hidden ? opener(e) : undefined, on = (e as HTMLInputElement).checked === true && r !== "Option" || ["aria-checked", "aria-selected", "aria-pressed"].some(a => e.getAttribute(a) === "true"), open = e.getAttribute("aria-expanded") === "true";
		const all: Item[] = [{ id: i, n, r, ...(where && { in: where }), ...(by && by !== e && { of: name(by)[0] || "a menu", by: id(by) }), ...((e.matches(":disabled") || e.getAttribute("aria-disabled") === "true") && { off: true as const }), ...(on && { on: true as const }), ...(open && { open: true as const }),
			...(hidden && { hidden: true as const }), ...(e.matches("[type=submit],form button:not([type])") && { submit: true as const }), ...(r === "Slider" && { range: [range(e).lo, range(e).hi] as [number, number] }), ...(from && { from }) }];
		const has = e.localName === "select" ? [...(e as HTMLSelectElement).options].slice(0, 60).map(o => tidy(o.label)) : open ? undefined : inside.get(e);
		if (has) has.forEach((c, j) => { if (c) all.push({ id: `${i}.${j}`, n: c, r: "Option", of: n, by: i }); });
		else if (e.matches(OPENERS) && !open && !byId(e, e.getAttribute("aria-controls")).length) all[0].unread = true;
		return all;
	}
	const roots = (): (Document | ShadowRoot)[] => { const out: (Document | ShadowRoot)[] = [document]; for (const r of out) for (const e of r.querySelectorAll("*")) if (e.shadowRoot && !e.id.startsWith("riff") && e.localName !== "riff-bar" && out.length < 200) out.push(e.shadowRoot); return out; };
	let known = new Set<Document | ShadowRoot>();
	const watch = new MutationObserver(all => {
		for (const m of all) { const e = m.target instanceof Element ? m.target : m.target.parentElement ?? (m.target as ShadowRoot).host; if (e && !(m.type === "characterData" && !e.closest(CONTROLS))) changed.add(e); }
		if (!changed.size) return;
		dirty = true; timer ??= setTimeout(update, document.hidden ? 1500 : 200);
	});

	function send(of: Iterable<Element>, all = false) {
		const t = performance.now(), out: Item[] = [], dropped: string[] = [], found = new Set<string>();
		const base = (i: string) => i.split(".")[0], had = new Map<string, string[]>();
		for (const k of live.keys()) if (k.includes(".")) had.set(base(k), [...had.get(base(k)) ?? [], k]);
		let links = 0; gather();
		for (const e of of) {
			// `live` already includes everything in `out`. A full refresh replaces the old set.
			if (all && (found.size >= 900 || e.localName === "a" && ++links > 300)) continue;
			if (!all && live.size >= 900 && !live.has(ids.get(e) ?? "")) continue;
			const now = items(e), i = ids.get(e);
			for (const x of now) { found.add(x.id); const said = JSON.stringify(x); if (all || live.get(x.id)?.said !== said) { live.set(x.id, { at: new WeakRef(e), said }); out.push(x); } }
			if (i) for (const k of [i, ...had.get(i) ?? []]) if (!found.has(k) && live.delete(k)) dropped.push(k);
		}
		for (const [k, v] of live) if (all ? !found.has(k) : !v.at.deref()?.isConnected) { live.delete(k); dropped.push(k); }
		if (all || out.length || dropped.length) void chrome.runtime.sendMessage({ t: "list", ...(all && { all }), items: out, ...(!all && dropped.length && { dropped }), ms: +(performance.now() - t).toFixed(1) }).catch(() => box.riffList!(false));
	}
	function whole() {
		dirty = false; checked = performance.now(); changed.clear(); clearTimeout(timer); timer = undefined;
		const now = roots(); for (const r of now) if (!known.has(r)) watch.observe(r, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: WATCH }); known = new Set(now);
		send(now.flatMap(r => [...r.querySelectorAll(CONTROLS)]), true); look();
	}
	/** Only around what changed. Something may have been missed, such as a label elsewhere, so a page that keeps changing is read whole now and then. */
	function update() {
		timer = undefined; if (!on) return;
		if (changed.size > 60 || changed.has(document.body) && document.body.childElementCount < 4 || performance.now() - checked > 30_000) return whole();
		const around = new Set<Element>();
		for (const e of changed) {
			const own = e.closest(CONTROLS); if (own) around.add(own);
			for (const x of e.querySelectorAll(CONTROLS)) around.add(x);
			if (e.shadowRoot && !known.has(e.shadowRoot)) return whole();
			if (around.size > 500) return whole();
		}
		changed.clear(); send(around); look();
	}
	/** A closed dropdown whose choices aren't in the page yet often has them in its component. */
	function look() {
		const list = [...document.querySelectorAll(OPENERS)], want = list.filter(e => !inside.has(e) && e.localName !== "select" && e.getAttribute("aria-expanded") !== "true");
		if (!want.length || performance.now() - asked < 3000) return;
		asked = performance.now();
		void chrome.runtime.sendMessage({ t: "inside", q: OPENERS }).then((r: { found?: Peeked[] }) => {
			if (!on) return;
			for (const e of want) inside.set(e, undefined!); // once each
			const got = (r?.found ?? []).flatMap(({ i, items }) => { const e = list[i]; if (!e?.isConnected || !items.length) return []; inside.set(e, items.map(tidy)); return [e]; });
			if (on && got.length) send(got);
		}).catch(() => {});
	}

	/** What's being done here now. He can stop it part of the way. */
	const jobs = new Map<number, AbortController>(), stopped = { error: "Stopped." };
	/** Until the page looks right, or it's been too long. Pages in the back have slow timers, so changes to the page are what's waited for. */
	const until = <T>(f: () => T | undefined | false, ms: number, stop?: AbortSignal) => new Promise<T | undefined>(done => {
		const try1 = () => { const r = f(); if (r) end(r); }, o = new MutationObserver(try1), t = setTimeout(() => end(f() || undefined), ms), halt = () => end(), end = (r?: T) => { o.disconnect(); clearTimeout(t); stop?.removeEventListener("abort", halt); done(r); };
		if (stop?.aborted) return end(); stop?.addEventListener("abort", halt);
		o.observe(document, { subtree: true, childList: true, attributes: true }); try1();
	});
	function click(e: Element) {
		const r = e.getBoundingClientRect(), o = { bubbles: true, cancelable: true, composed: true, button: 0, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, pointerId: 1, pointerType: "mouse", isPrimary: true };
		// Many menus open on the press itself, not on the click.
		e.dispatchEvent(new PointerEvent("pointerdown", { ...o, buttons: 1 })); e.dispatchEvent(new MouseEvent("mousedown", { ...o, buttons: 1 }));
		e.dispatchEvent(new PointerEvent("pointerup", o)); e.dispatchEvent(new MouseEvent("mouseup", o)); (e as HTMLElement).click();
	}
	const choices = () => new Set([...document.querySelectorAll("[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option]," + CONTROLS)].filter(shown));
	const open = async (e: Element, stop: AbortSignal) => { const was = choices(); if (e.getAttribute("aria-expanded") !== "true") click(e); return await until(() => { const now = [...choices()].filter(x => !was.has(x)); return now.length ? now : undefined; }, 1500, stop); };
	async function press(stop: AbortSignal, on: string, called: string, peek: boolean): Promise<object> {
		gather();
		const [i, choice] = on.split("."), e = live.get(on)?.at.deref(), gone = { error: "That isn't in the page any more. Look again." };
		if (!e?.isConnected || !items(e).some(x => x.id === on && x.n === called)) return gone;
		if (e.matches(":disabled") || e.getAttribute("aria-disabled") === "true") return { error: "It's off now." };
		if (peek) {
			if (!e.matches(OPENERS)) return { error: "That doesn't open a list." };
			const now = await open(e, stop), names = (now ?? []).map(x => name(x)[0]).filter(Boolean).slice(0, 60);
			const key = { key: "Escape", code: "Escape", bubbles: true, cancelable: true }; (now?.[0] ?? e).dispatchEvent(new KeyboardEvent("keydown", key));
			await until(() => e.getAttribute("aria-expanded") !== "true", 400); if (e.getAttribute("aria-expanded") === "true") click(e);
			if (stop.aborted) return stopped;
			if (names.length) { inside.set(e, names); send([e]); }
			return names.length ? { ok: true, changed: names.map(n => `choice ${JSON.stringify(n)}`) } : { error: "Nothing showed when it was opened." };
		}
		if (choice !== undefined && e.localName === "select") {
			const s = e as HTMLSelectElement, o = s.options[+choice]; if (tidy(o?.label) !== called || o.disabled) return gone;
			s.selectedIndex = +choice; for (const t of ["input", "change"]) s.dispatchEvent(new Event(t, { bubbles: true })); return { ok: true, changed: [`${called} chosen`] };
		}
		let target: Element | undefined = e;
		if (choice !== undefined || !shown(e)) {
			const by = choice !== undefined ? e : opener(e); if (!by || !shown(by)) return { error: "It's hidden, and nothing known shows it." };
			const now = await open(by, stop); if (stop.aborted) return stopped; const same = (now ?? []).filter(x => name(x)[0] === called); target = shown(e) && choice === undefined ? e : same.length === 1 ? same[0] : undefined;
			if (!target) return { error: `${JSON.stringify(name(by)[0])} is open, but ${JSON.stringify(called)} isn't there once.` };
		}
		const before = location.href; click(target); await until(() => location.href !== before, 250, stop);
		return { ok: true, ...(location.href !== before && { changed: ["the page's address"] }) };
	}
	/** Moves a slider the way its keys do, and says where it ended up. Never by its name alone if two could be meant. */
	async function set(stop: AbortSignal, on: string, called: string, value?: number, change?: number): Promise<object> {
		let e = live.get(on)?.at.deref(); const gone = { error: "That isn't in the page any more. Look again." };
		if (!e?.isConnected || role(e) !== "Slider" || name(e)[0] !== called) return gone;
		if (!shown(e)) return { error: "It's hidden." };
		const where = (places.clear(), place(e)), q = JSON.stringify(called);
		// A page may draw it anew while it moves. Then it's the one with the same name in the same place, if there's one.
		const it = () => {
			if (e?.isConnected) return e;
			places.clear(); const same = roots().flatMap(r => [...r.querySelectorAll("input[type=range],[role=slider]")]).filter(x => shown(x) && name(x)[0] === called && place(x) === where);
			return e = same.length === 1 ? same[0] : undefined;
		};
		const at = () => { const x = it(); return x ? range(x).at : NaN; }, { own, at: was, lo, hi } = range(e);
		if (e.matches(":disabled") || e.getAttribute("aria-disabled") === "true") return { error: "It's off now." };
		if (Number.isNaN(was)) return { error: "It doesn't say where it is." };
		if (value !== undefined && (value < lo || value > hi)) return { error: `It goes from ${lo} to ${hi}.` };
		const to = value ?? Math.min(hi, Math.max(lo, was + change!));
		if (own && was !== to) { (e as HTMLInputElement).value = String(to); for (const t of ["input", "change"]) e.dispatchEvent(new Event(t, { bubbles: true })); }
		else if (was !== to) {
			const key = async (key: string) => {
				const x = it(), from = at(); if (!x || stop.aborted) return 0;
				const o = { key, code: key, bubbles: true, cancelable: true, composed: true }, took = !x.dispatchEvent(new KeyboardEvent("keydown", o)); x.dispatchEvent(new KeyboardEvent("keyup", o));
				if (took && at() === from) await until(() => at() !== from, 150, stop);
				return at() - from;
			};
			if (to === lo) await key("Home"); else if (to === hi) await key("End");
			for (let i = 0, left = to - at(); left && i < 300; i++) {
				const moved = await key(left < 0 ? "ArrowDown" : "ArrowUp"), now = to - at();
				if (!moved || Number.isNaN(now)) break;
				if (Math.abs(now) >= Math.abs(left)) { await key(left < 0 ? "ArrowUp" : "ArrowDown"); break; } // its steps are bigger than what's left, or it goes the other way
				left = now;
			}
		}
		await until(() => false, 700, stop); // the page may put it back
		if (stop.aborted) return stopped;
		const now = at(); if (Number.isNaN(now)) return { error: `${q} was moved, but can't be found again to check it.` };
		// Fractions in a page are rarely exact.
		return Math.abs(now - to) < (hi - lo) / 1000 ? { ok: true, changed: [was === now ? `${q} was already at ${now}` : `${q} went from ${was} to ${now}`] } : { error: `${q} is at ${now}, not ${to}. It was at ${was}.` };
	}
	chrome.runtime.onMessage.addListener((m, from, reply) => {
		if (from.id !== chrome.runtime.id || !m?.riff) return;
		if (m.riff === "off") return void box.riffList!(false);
		if (m.riff === "cancel") return void jobs.get(m.id)?.abort();
		if (!on || !/^(?:press|peek|set)$/.test(m.riff)) return;
		const job = new AbortController(); jobs.set(m.id, job);
		(m.riff === "set" ? set(job.signal, String(m.on), String(m.name), m.value, m.change) : press(job.signal, String(m.on), String(m.name), m.riff === "peek")).then(reply, () => reply({ error: "The page wouldn't do that." })).finally(() => jobs.delete(m.id)); return true;
	});
	box.riffList = now => {
		if (on = now) { whole(); return; }
		for (const j of jobs.values()) j.abort();
		watch.disconnect(); known.clear(); clearTimeout(timer); timer = undefined; changed.clear(); live.clear();
	};
}
box.riffList!(true);
