// The only part of Riff that runs in the page's own world, because only page code can see what its framework knows.
// It answers questions about where elements come from. It holds nothing private, and nobody trusts its answers.
type Source = { fileName: string; lineNumber: number; columnNumber: number };
type Spot = { file?: string; line?: number; col?: number; stack?: string; name?: string; cls?: string };

// React's dev JSX call gets the file, line and column of every element, and React 19 throws them away. Keep them by props object.
const sources = new WeakMap<object, Source>();
Object.defineProperty(Object.prototype, "jsxDEV", {
	configurable: true, get: () => undefined,
	set(real) {
		const value = typeof real !== "function" ? real : function (type: any, props: any, key: any, fixed: any, source?: Source, self?: any) {
			const el = real(type, props, key, fixed, source, self);
			if (source?.fileName && el?.props) sources.set(el.props, source);
			return el;
		};
		Object.defineProperty(this, "jsxDEV", { value, writable: true, enumerable: true, configurable: true });
	},
});

// Vite reloads the page for changes it can't swap in. For a moment after one of Riff's own edits, Riff updates the page in
// place instead, so scroll and typed text survive.
let soft = 0, hot = false;
const Native = window.WebSocket;
window.WebSocket = new Proxy(Native, { construct(target, args, self) {
	const ws: WebSocket = Reflect.construct(target, args, self);
	if ([args[1]].flat().includes("vite-hmr")) {
		hot = true;
		ws.addEventListener("message", e => {
			if (typeof e.data !== "string" || !/"type":"(full-reload|error)"/.test(e.data)) return;
			let m: any; try { m = JSON.parse(e.data); } catch { return; }
			if (m.type === "full-reload" && Date.now() < soft) { e.stopImmediatePropagation(); dispatchEvent(new CustomEvent("riff-reload")); }
			if (m.type === "error") broke(m.err?.message ?? "it no longer compiles");
		});
	}
	// Next reports the same thing its own way.
	if (/\/_next\/(hmr|webpack-hmr)/.test(String(args[0]))) ws.addEventListener("message", e => {
		if (typeof e.data !== "string" || !e.data.startsWith('{"type":"built"')) return;
		try { const [first] = JSON.parse(e.data).errors; if (first) broke(first.message ?? first); } catch { /* not ours to read */ }
	});
	return ws;
} });
const broke = (what: unknown) => dispatchEvent(new CustomEvent("riff-broke", { detail: String(what).replace(/\u001b\[[\d;]*m/g, "").slice(0, 600) }));
addEventListener("error", e => { const m = (e as ErrorEvent).message; if (m) broke(`while running: ${m}`); });

const field = (el: any, start: string) => { for (const k in el) if (k.startsWith(start)) return el[k]; };
const props = (el: any) => field(el, "__reactProps$") ?? field(el, "__reactFiber$")?.memoizedProps;
const serverFrames = (stack: unknown) => { const s = String((stack as any)?.stack ?? stack ?? "").split("\n").filter(l => l.includes("/.next/") && !/node_modules/.test(l)).slice(0, 4).join("\n"); return s || undefined; };
function spot(p: any, stack: unknown): Spot | undefined {
	const s = p && sources.get(p);
	if (s) return { file: s.fileName, line: s.lineNumber, col: s.columnNumber };
	const frames = serverFrames(stack);
	return frames ? { stack: frames } : undefined;
}
const nameOf = (t: any): string | undefined => typeof t === "string" ? t : t?.displayName ?? t?.name ?? (t?.render && nameOf(t.render)) ?? (t?.type && nameOf(t.type));
/** The components whose markup made this element, innermost first, each with the place it's used. */
function owners(el: Element): Spot[] {
	const out: Spot[] = [];
	for (let o = field(el, "__reactFiber$")?._debugOwner; o && out.length < 6; o = o._debugOwner ?? o.owner) {
		const p = o.memoizedProps ?? o.props, at = spot(p, o._debugStack ?? o.debugStack);
		if (at) out.push({ ...at, name: o.name ?? nameOf(o.type), cls: typeof p?.className === "string" ? p.className : undefined });
	}
	return out;
}
function written(el: any): Spot | undefined {
	const fiber = field(el, "__reactFiber$");
	if (fiber) return spot(props(el), fiber._debugStack) ?? spot(fiber.memoizedProps, undefined);
	const svelte = el.__svelte_meta?.loc;
	if (svelte) return { file: svelte.file, line: svelte.line, col: svelte.column + 1 };
	const vue = el.__vueParentComponent?.type?.__file;
	return vue ? { file: vue } : undefined;
}
/** Whether each use of a component around an element is the only one, so a change there touches nothing else. */
function uses(el: Element, chain: (Spot & { n?: number })[]) {
	const all = [...document.body.querySelectorAll(el.tagName)].map(x => new Set(owners(x).map(key)));
	for (const c of chain) c.n = all.filter(s => s.has(key(c))).length;
}
const has = (cls: string | undefined, tokens: string[]) => { const w = (cls ?? "").split(/\s+/); return tokens.length > 0 && tokens.every(t => w.includes(t)); };
/** Where these classes were written: the outermost component they were passed to, or the element itself. */
const home = (el: Element, tokens: string[]) => owners(el).filter(o => has(o.cls, tokens)).at(-1) ?? written(el) ?? owners(el)[0];
const key = (s: Spot | undefined) => s && (s.file ? `${s.file}:${s.line}:${s.col}` : s.stack?.split("\n")[0].replace(/\?\d+(?=:)/, ""));
const said = (c: any): string => typeof c === "string" || typeof c === "number" ? String(c) : Array.isArray(c) ? c.map(said).join("") : "";
const kind = () => field(document, "__reactContainer$") || field(document.body?.querySelector("*") ?? {}, "__reactFiber$") || [...document.body?.children ?? []].some(e => field(e, "__reactContainer$") || field(e, "__reactFiber$")) ? "react" : (document.querySelector("[data-v-app]") ? "vue" : [...document.querySelectorAll("body *")].slice(0, 400).some(e => (e as any).__svelte_meta) ? "svelte" : "");
const willHydrate = () => ["__next_f", "__NEXT_DATA__", "__reactRouterContext", "__remixContext", "__TSR__", "$_TSR"].some(k => k in window);

addEventListener("riff-ask", e => {
	const el = e.target as Element, q = JSON.parse((e as CustomEvent).detail), hit = (x: Element) => x.dispatchEvent(new CustomEvent("riff-hit"));
	let a: any = null;
	if (q.q === "page") a = { kind: kind(), hot, waiting: willHydrate() && !kind() };
	else if (q.q === "where") a = { at: written(el), chain: owners(el), home: home(el, q.tokens ?? []) }, q.counts && uses(el, a.chain);
	else if (q.q === "now") { const p = props(el); a = p ? { text: said(p.children), attr: q.attr ? p[q.attr === "class" ? "className" : q.attr] ?? null : null } : null; }
	else if (q.q === "same") {
		const want = key(home(el, q.tokens ?? []));
		if (want) for (const x of document.body.querySelectorAll(el.tagName)) if ((!q.tokens?.length || has(x.getAttribute("class") ?? "", q.tokens)) && key(home(x, q.tokens ?? [])) === want) hit(x);
	} else if (q.q === "cold") { if (kind() === "react") { const walk = (p: Element) => { for (const c of p.children) if (/^(SCRIPT|STYLE|RIFF-)/.test(c.tagName)) continue; else if (field(c, "__reactFiber$") || field(p, "__reactFiber$")?.child === null || field(c, "__reactContainer$")) walk(c); else hit(c); }; walk(document.body); } }
	else if (q.q === "soft") soft = Date.now() + q.ms;
	dispatchEvent(new CustomEvent("riff-answer", { detail: JSON.stringify(a) }));
}, true);
