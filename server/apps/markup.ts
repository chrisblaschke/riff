// Finds elements, attributes and text in source files, with exact offsets, so an edit replaces only the characters it means to.
import { parse as babel } from "@babel/parser";

export type Span = [number, number];
export type Attr = { name: string; at: Span; value?: Span; kind: "string" | "expr" | "bare"; strings: Span[] };
export type El = {
	name: string; at: Span; open: Span; inner?: Span; attrs: Attr[]; line: number; col: number; parent?: El;
	/** Sits straight in its parent's markup, not inside an expression that may render it many times or not at all. */
	direct: boolean;
	texts: Span[]; exprs: Span[];
};
export type Markup = { els: El[]; strings: Span[]; jsx: boolean };

export const isJsx = (file: string) => /\.[mc]?[jt]sx?$/.test(file);
const isMarkup = (file: string) => /\.(html?|astro|svelte|vue)$/.test(file);

export function parseMarkup(file: string, text: string): Markup | undefined {
	try { return isJsx(file) ? jsx(file, text) : isMarkup(file) ? html(text) : undefined; } catch { return undefined; }
}

function jsx(file: string, text: string): Markup {
	const ast = babel(text, { sourceType: "module", plugins: [...(/\.[mc]?tsx?$/.test(file) ? ["typescript" as const] : []), ...(/\.[mc]?ts$/.test(file) ? [] : ["jsx" as const]), "decorators"] });
	const els: El[] = [], strings: Span[] = [];
	const literals = (n: any, out: Span[]) => {
		if (!n || typeof n !== "object") return;
		if (Array.isArray(n)) { for (const x of n) literals(x, out); return; }
		if (n.type === "StringLiteral") out.push([n.start + 1, n.end - 1]);
		else if (n.type === "TemplateElement") out.push([n.start, n.end]);
		else for (const k in n) if (k !== "loc" && !k.endsWith("Comments")) literals(n[k], out);
	};
	const label = (n: any): string => n.type === "JSXMemberExpression" ? `${label(n.object)}.${label(n.property)}` : n.type === "JSXNamespacedName" ? `${n.namespace.name}:${n.name.name}` : n.name;
	const walk = (n: any, parent: El | undefined, direct: boolean) => {
		if (!n || typeof n !== "object") return;
		if (Array.isArray(n)) { for (const x of n) walk(x, parent, direct); return; }
		if (n.type === "StringLiteral") strings.push([n.start + 1, n.end - 1]);
		else if (n.type === "TemplateElement") strings.push([n.start, n.end]);
		if (n.type === "JSXElement") {
			const o = n.openingElement, el: El = { name: label(o.name), at: [n.start, n.end], open: [o.start, o.end], inner: n.closingElement ? [o.end, n.closingElement.start] : undefined, line: n.loc.start.line, col: n.loc.start.column + 1, parent, direct, texts: [], exprs: [], attrs: [] };
			for (const a of o.attributes) if (a.type === "JSXAttribute") {
				const v = a.value, inside: Span[] = [];
				literals(v, inside);
				el.attrs.push({ name: label(a.name), at: [a.start, a.end], kind: !v ? "bare" : v.type === "StringLiteral" ? "string" : "expr", value: v ? [v.start + 1, v.end - 1] : undefined, strings: inside });
			}
			for (const c of n.children) if (c.type === "JSXText") { if (text.slice(c.start, c.end).trim()) el.texts.push([c.start, c.end]); }
				else if (c.type === "JSXExpressionContainer" && c.expression.type !== "JSXEmptyExpression") {
					if (c.expression.type === "StringLiteral") el.texts.push([c.start, c.end]); else el.exprs.push([c.start, c.end]);
				}
			els.push(el);
			walk(o.attributes, el, false);
			for (const c of n.children) walk(c, el, c.type === "JSXElement");
			return;
		}
		if (n.type === "JSXFragment") { for (const c of n.children) walk(c, parent, c.type === "JSXElement"); return; }
		for (const k in n) if (k !== "loc" && !k.endsWith("Comments")) walk(n[k], parent, false);
	};
	walk(ast.program, undefined, false);
	return { els, strings, jsx: true };
}

const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
/** Past a balanced {…}, minding strings and comments. */
function braces(t: string, i: number) {
	let depth = 0;
	for (; i < t.length; i++) {
		const c = t[i];
		if (c === "{") depth++;
		else if (c === "}") { if (--depth === 0) return i + 1; }
		else if (c === '"' || c === "'" || c === "`") {
			const end = t.slice(i + 1).search(new RegExp(`(?<!\\\\)${c}`));
			// An apostrophe in words inside an expression isn't a string.
			if (end >= 0 && (c === "`" || !t.slice(i + 1, i + 1 + end).includes("\n"))) i += end + 1;
		}
	}
	return t.length;
}
function html(t: string): Markup {
	const els: El[] = [], strings: Span[] = [], stack: El[] = [], lines = [0];
	for (let i = 0; i < t.length; i++) if (t[i] === "\n") lines.push(i + 1);
	const place = (at: number) => { let lo = 0, hi = lines.length; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (lines[mid] <= at) lo = mid; else hi = mid; } return { line: lo + 1, col: at - lines[lo] + 1 }; };
	let i = /^---\r?\n[^]*?\r?\n---/.exec(t)?.[0].length ?? 0, text = i, depth = 0;
	const flush = (end: number) => {
		const p = stack.at(-1), s = t.slice(text, end);
		if (p && s.trim() && !depth) (/[{}]/.test(s) ? p.exprs : p.texts).push([text, end]);
		for (const c of s) if (c === "{") depth++; else if (c === "}") depth = Math.max(0, depth - 1);
	};
	while (i < t.length) {
		if (t[i] !== "<") { i++; continue; }
		if (t.startsWith("<!--", i)) { flush(i); i = t.indexOf("-->", i); i = text = i < 0 ? t.length : i + 3; continue; }
		const close = /^<\/([\w:.-]+)\s*>/.exec(t.slice(i, i + 80)), open = /^<([A-Za-z][\w:.-]*)/.exec(t.slice(i, i + 80));
		if (close) {
			flush(i);
			const k = stack.findLastIndex(e => e.name === close[1]);
			if (k >= 0) { const e = stack[k]; e.inner = [e.open[1], i]; e.at = [e.at[0], i + close[0].length]; for (const x of stack.splice(k + 1)) { x.inner = [x.open[1], i]; x.at = [x.at[0], i]; } stack.pop(); }
			i = text = i + close[0].length; continue;
		}
		if (!open) { i++; continue; }
		flush(i);
		const el: El = { name: open[1], at: [i, i], open: [i, i], attrs: [], ...place(i), parent: stack.at(-1), direct: !depth, texts: [], exprs: [] };
		let j = i + open[0].length, self = false;
		while (j < t.length) {
			while (/\s/.test(t[j] ?? "")) j++;
			if (t[j] === ">") { j++; break; }
			if (t.startsWith("/>", j)) { self = true; j += 2; break; }
			if (t[j] === "{") { j = braces(t, j); continue; }
			const n = /^[^\s=>/]+/.exec(t.slice(j, j + 200))?.[0];
			if (!n) { j++; continue; }
			const a: Attr = { name: n, at: [j, j + n.length], kind: "bare", strings: [] };
			j += n.length;
			if (/^\s*=/.test(t.slice(j, j + 20))) {
				j = t.indexOf("=", j) + 1; while (/\s/.test(t[j] ?? "")) j++;
				const q = t[j];
				if (q === '"' || q === "'") { const e = t.indexOf(q, j + 1); a.value = [j + 1, e < 0 ? t.length : e]; j = (e < 0 ? t.length : e) + 1; a.kind = /^[:@]|^v-|^bind:/.test(n) || /[{]/.test(t.slice(...a.value)) ? "expr" : "string"; }
				else if (q === "{") { const e = braces(t, j); a.value = [j + 1, e - 1]; j = e; a.kind = "expr"; }
				else { const e = j + (/^[^\s>]*/.exec(t.slice(j, j + 500))?.[0].length ?? 0); a.value = [j, e]; j = e; a.kind = "string"; }
				if (a.value) a.strings = a.kind === "string" ? [a.value] : [...t.slice(...a.value).matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)].map(m => [a.value![0] + m.index + 1, a.value![0] + m.index + m[0].length - 1] as Span);
				if (a.kind === "expr" && q !== "{" && !/^[:@v]/.test(n)) a.strings = [a.value!];
			}
			a.at = [a.at[0], j];
			el.attrs.push(a); strings.push(...a.strings);
		}
		el.open = [i, j]; el.at = [i, j];
		els.push(el);
		i = text = j;
		if (self || VOID.test(el.name)) continue;
		if (/^(script|style|textarea|title)$/i.test(el.name)) {
			const e = t.toLowerCase().indexOf(`</${el.name.toLowerCase()}`, i), end = e < 0 ? t.length : e;
			el.inner = [i, end]; if (/^t/i.test(el.name)) el.texts.push([i, end]);
			i = t.indexOf(">", end) + 1 || t.length; text = i; el.at = [el.at[0], i]; continue;
		}
		stack.push(el);
	}
	return { els, strings, jsx: false };
}

const words = (s: string) => s.split(/\s+/).filter(Boolean);
/** The element a line and column point at, allowing for the file having shifted since the page was built from it. */
export function findEl(m: Markup, text: string, want: { line?: number; col?: number; tag: string; cls: string; nth?: [number, number]; text?: string; html?: string; name?: string }): El | undefined {
	const live = new Set(words(want.cls));
	const plausible = (e: El) => {
		if (want.name ? e.name !== want.name : /^[a-z]/.test(e.name) ? e.name !== want.tag : true) return false;
		const c = e.attrs.find(a => /^(class|className)$/.test(a.name));
		return want.name || !c || c.kind !== "string" || words(text.slice(...c.value!)).every(w => live.has(w) || !live.size);
	};
	if (want.line !== undefined) {
		// Compilers disagree on whether a position is the "<", the name, or the end of the tag.
		const col = want.col ?? 0, near = (e: El) => e.line === want.line && Math.abs(e.col - col) <= 1;
		const exact = m.els.find(e => near(e) && (want.name ? !/^[a-z]/.test(e.name) : plausible(e)));
		if (exact) return exact;
		const at = text.split("\n").slice(0, want.line - 1).reduce((n, l) => n + l.length + 1, 0) + col - 1;
		const around = m.els.filter(e => e.open[0] <= at && at <= e.open[1] + 1 && plausible(e)).at(-1);
		if (around) return around;
		const all = m.els.filter(plausible).map(e => ({ e, d: Math.abs(e.line - want.line!) })).sort((a, b) => a.d - b.d);
		return all[0] && (all.length === 1 || all[0].d < all[1].d) ? all[0].e : undefined;
	}
	const tag = /^<[^>]*>/.exec(want.html ?? "")?.[0].replace(/&amp;/g, "&"), has = (name: string, value: string) => !tag || want.name !== undefined || tag.includes(` ${name}="${value.replace(/&amp;/g, "&")}"`);
	const said = want.text?.replace(/\s+/g, " ").trim(), same = m.els.filter(e => {
		if (!plausible(e)) return false;
		const c = e.attrs.find(a => /^(class|className)$/.test(a.name));
		return (want.name || !!c || !live.size) && e.attrs.every(a => a.kind !== "string" || !/^(id|href|alt|name|type|placeholder|aria-label|for)$/.test(a.name) || has(a.name, text.slice(...a.value!)));
	});
	if (same.length === 1) return same[0];
	const exact = same.filter(e => { const c = e.attrs.find(a => a.name === "class"); return (c?.value ? words(text.slice(...c.value)).length : 0) === live.size; });
	if (want.nth && exact.length === want.nth[1]) return exact[want.nth[0]];
	const spoken = said ? exact.filter(e => e.inner && text.slice(...e.inner).replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim() === said) : [];
	return spoken.length === 1 ? spoken[0] : undefined;
}
