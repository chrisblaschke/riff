// Turns an operation into a source edit with ordinary code. Each function returns true when it's certain, and otherwise
// leaves the draft alone so the source writer (Astra) can do it.
import type { Op } from "../ops.ts";
import { declsOf, findRule, parse, setDecls, sheets, tokens } from "./css.ts";
import type { Fact, OpFact, Spot } from "./facts.ts";
import { findEl, isJsx, parseMarkup, type El, type Markup, type Span } from "./markup.ts";
import type { Project } from "./project.ts";
import { fileOf, spotIn } from "./spots.ts";
import type { Swap, Tailwind } from "./tailwind.ts";

/** Changes being prepared, held in memory until they're all known to be good. */
export class Draft {
	readonly files = new Map<string, { was: string; now: string }>();
	/** Classes made up in this change, by the element they're for. */
	readonly named = new Map<string, string>();
	constructor(readonly project: Project) {}
	async text(file: string) {
		const have = this.files.get(file);
		if (have) return have.now;
		const got = await this.project.read(file);
		if (!got) return;
		if (!this.files.has(got.file)) this.files.set(got.file, { was: got.text, now: got.text });
		return this.files.get(got.file)!.now;
	}
	set(file: string, now: string) { this.files.get(file)!.now = now; return true; }
	splice(file: string, [s, e]: Span, text: string) { const f = this.files.get(file)!; return this.set(file, f.now.slice(0, s) + text + f.now.slice(e)); }
	changes() { return [...this.files].filter(([, f]) => f.was !== f.now).map(([file, f]) => ({ file, before: f.was, after: f.now })); }
	mark() { return new Map([...this.files].map(([k, v]) => [k, v.now])); }
	reset(mark: Map<string, string>) { for (const [k, v] of this.files) v.now = mark.get(k) ?? v.was; }
}
export type Found = { file: string; text: string; m: Markup; el: El };

export async function find(d: Draft, f: Fact, spot: Spot | undefined = f.at, name?: string): Promise<Found | undefined> {
	const own = spot === f.at, pos = spot ? await spotIn(d.project, spot) : undefined;
	const file = pos?.file ?? (own ? await fileOf(d.project, f) : undefined), text = file && await d.text(file);
	if (!file || !text) return;
	const m = parseMarkup(file, text);
	if (!m) return;
	const el = findEl(m, text, { line: pos?.line, col: pos?.col, tag: f.tag, cls: own ? f.cls : "", nth: f.nth, text: f.text, html: f.html, name });
	return el && { file, text, m, el };
}

const words = (s: string) => s.split(/\s+/).filter(Boolean);
const classAttr = (e: El) => e.attrs.find(a => /^(class|className)$/.test(a.name));
function rewrite(text: string, remove: string[], add: string[]) {
	const parts = text.split(/(\s+)/), at = parts.findIndex(p => remove.includes(p));
	if (at >= 0) parts[at] = add.join(" ");
	else { const lead = /^\s*/.exec(text)![0]; return lead + [...words(text), ...add].join(" ") + (text.length > lead.length ? /\s*$/.exec(text)![0] : ""); }
	for (let i = 0; i < parts.length; i++) if (i !== at && remove.includes(parts[i])) { parts[i] = ""; if (i) parts[i - 1] = ""; else if (parts[1] !== undefined) parts[1] = ""; }
	return at >= 0 && !add.length ? parts.join("").replace(/ {2,}/g, " ").replace(/^ | $/g, "") : parts.join("");
}

const swapIn = (d: Draft, at: Found, s: Span, remove: string[], add: string[]) => d.splice(at.file, s, rewrite(at.text.slice(...s), remove, add));
const addClass = (d: Draft, at: Found, add: string[]) => { const p = at.el.open[0] + 1 + at.el.name.length; return d.splice(at.file, [p, p], ` ${at.m.jsx ? "className" : "class"}="${add.join(" ")}"`); };
/** Swap classes where they're written: on the element, on the component that passed them in, or in a variant table in the same file. */
export async function classes(d: Draft, o: OpFact, home: Spot | undefined, remove: string[], add: string[]): Promise<boolean> {
	const f = o.el!, spots: [Spot | undefined, string?][] = home && home !== f.at ? [[home, home.name], [f.at]] : [[f.at]];
	for (const [spot, name] of spots) {
		const at = await find(d, f, spot, name);
		if (!at) continue;
		const a = classAttr(at.el), has = (s: Span) => { const w = words(at.text.slice(...s)); return remove.length > 0 && remove.every(c => w.includes(c)); };
		// A component's own markup is behind every use of it, on this page and others.
		const shared = async () => { const use = !name && f.chain[0]; if (use && (await spotIn(d.project, use))?.file !== at.file) o.shared = use.name; return true; };
		if (a?.strings.length) {
			const holds = remove.length ? a.strings.filter(has) : a.kind === "string" || a.strings.length === 1 ? [a.strings[0]] : [];
			if (holds.length === 1) return swapIn(d, at, holds[0], remove, add) && shared();
		}
		if (!a && !remove.length && /^[a-z]/.test(at.el.name)) return addClass(d, at, add) && shared();
		if (remove.length) { // cva() and friends: the one string in this file with these classes that this element really has
			const live = new Set(words(f.cls)), holds = at.m.strings.filter(s => has(s) && words(at.text.slice(...s)).every(w => live.has(w)));
			if (holds.length === 1) return swapIn(d, at, holds[0], remove, add) && shared();
		}
	}
	return false;
}
/** Just this one: put the classes where it's used, on its own tag or on the component's. */
async function classesHere(d: Draft, o: OpFact, { remove, add, beside }: Swap): Promise<boolean> {
	const f = o.el!;
	for (const [spot, name, uses] of [[f.at, undefined, o.n], ...f.chain.map(c => [c, c.name, c.n ?? 0])] as [Spot | undefined, string | undefined, number][]) {
		if (uses !== 1) continue;
		const at = await find(d, f, spot, name), a = at && classAttr(at.el);
		if (!at || (a && a.strings.length !== 1)) continue;
		if (!name && f.chain[0] && (await spotIn(d.project, f.chain[0]))?.file !== at.file) continue; // alone on this page, but inside a component other pages use
		if (!a) return add.length > 0 && addClass(d, at, name ? beside : add);
		const have = words(at.text.slice(...a.strings[0])), old = remove.filter(c => have.includes(c));
		return swapIn(d, at, a.strings[0], old, old.length === remove.length ? add : beside);
	}
	return false;
}

/** No class of its own yet: give it one, and a rule next to the styles it already has. */
async function ownClass(d: Draft, o: OpFact, wanted: [string, string][], state: string, only: boolean): Promise<boolean> {
	const f = o.el!, near = o.style?.rule?.selector ?? "", first = /^[a-z][\w-]*$/i.exec(words(f.cls)[0] ?? "")?.[0] ?? (/^h\d$/.test(f.tag) ? "heading" : f.tag);
	let name = d.named.get(f.id), at: Found | undefined;
	for (const [spot, use, uses] of [[f.at, undefined, o.n], ...f.chain.map(c => [c, c.name, c.n ?? 0])] as [Spot | undefined, string | undefined, number][]) {
		if (only && uses !== 1) continue;
		const got = await find(d, f, spot, use);
		if (!got) continue;
		if (only && !use && f.chain[0] && (await spotIn(d.project, f.chain[0]))?.file !== got.file) { // the usual component passes a class through, or it can't be done here
			if (!/className|\bclass\b|\.\.\./.test(got.text.slice(got.el.open[0] + 1 + got.el.name.length, got.el.open[1]).replace(/class(Name)?=/, ""))) return false;
			continue;
		}
		at = got; break;
	}
	const a = at && classAttr(at.el);
	if (!at || (a && (a.strings.length !== 1 || a.kind !== "string"))) return false;
	if (!name) {
		const slug = f.text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]/g, "").trim().split(/\s+/).slice(0, 2).join("-") || "one", used = (await Promise.all((await styleFiles(d)).map(x => d.text(x)))).join("\n");
		name = `${first}-${slug}`;
		for (let i = 2; used.includes("." + name); i++) name = `${first}-${slug}-${i}`;
		if (a) swapIn(d, at, a.strings[0], [], [name]); else addClass(d, at, [name]);
		d.named.set(f.id, name);
	}
	return newRule(d, `${near && !/[,:]/.test(near) ? near : ""}.${name}${state}`, wanted, near || f.cls || f.parent?.cls || "", at.file);
}
/** Add a rule where rules like it live: beside the one it builds on, in the component's own styles, or in the main stylesheet. */
export async function newRule(d: Draft, selector: string, wanted: [string, string][], near: string, home?: string): Promise<boolean> {
	const beside = /[.#>[]/.test(near) ? [near] : words(near).map(c => "." + c);
	let best: { score: number; file: string; span: Span; css: string } | undefined;
	for (const file of await styleFiles(d)) {
		const text = (await d.text(file)) ?? "", scoped = /\.(astro|svelte|vue)$/.test(file) && file !== home;
		if (/\.html?$/.test(file) && file !== home) continue;
		for (const sheet of sheets(file, text)) {
			if (/\.module\.|theme|token|reset/i.test(file) || (scoped && !/is:global|:global/.test(text.slice(Math.max(0, sheet.start - 60), sheet.start)))) continue;
			const root = parse(sheet.text), beside1 = root && beside.map(selector => findRule(root, { selector })).find(Boolean)?.rule;
			if (!root) continue;
			const score = (file === home ? 1e6 : 0) + (beside1 ? 1e5 : 0) + (file.split("/")[0] === home?.split("/")[0] ? 1e5 : 0) + Math.min(9e4, root.nodes.length);
			if (best && best.score >= score) continue;
			const same = findRule(root, { selector })?.rule, unit = /\n([ \t]+)[\w-]+\s*:/.exec(sheet.text)?.[1] ?? "  ";
			if (same) setDecls(same, wanted);
			else {
				const flat = beside1 ? !String(beside1).includes("\n") : false, body = flat ? ` ${wanted.map(([p, v]) => `${p}: ${v};`).join(" ")} ` : `\n${wanted.map(([p, v]) => `${unit}${p}: ${v};`).join("\n")}\n`;
				const css = `${selector} {${body}}`, made = parse(css)!.first!;
				made.raws.before = flat ? "\n" : "\n\n";
				let after = beside1; // keep an element's :hover and friends together with it
				while (after && after.next()?.type === "rule" && (after.next() as typeof after).selector.startsWith(beside1!.selector + ":")) after = after.next() as typeof after;
				if (after) after.after(made); else root.append(made);
				made.raws.before = after && flat ? "\n" : root.nodes.length === 1 ? "\n" : "\n\n";
			}
			best = { score, file, span: [sheet.start, sheet.end], css: root.toString() };
		}
	}
	return !!best && d.splice(best.file, best.span, best.css);
}

const variant = (token: string) => token.slice(0, token.lastIndexOf(":", token.includes("[") ? token.indexOf("[") : undefined) + 1);
const camel = (p: string) => p.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

export async function style(d: Draft, tw: Tailwind | undefined, op: Op & { t: "style" }, o: OpFact): Promise<boolean> {
	const f = o.el, s = o.style;
	if (!f || !s || (op.only && s.how === "inline" && o.n > 1)) return false;
	const wanted = declsOf(op.css);
	if ((op.only && s.how === "rule") || s.how === "none") return ownClass(d, o, wanted, op.state ?? "", !!op.only);
	if (s.how === "inline" && !op.state) {
		const at = await find(d, f), a = at?.el.attrs.find(a => a.name === "style");
		if (!at || !a?.value) return false;
		if (!at.m.jsx && a.kind === "string") {
			const root = parse(`x{${at.text.slice(...a.value)}}`);
			if (root?.first?.type !== "rule") return false;
			setDecls(root.first, wanted);
			return d.splice(at.file, a.value, root.toString().replace(/^x\{|\}$/g, "").trim());
		}
		let text = at.text.slice(...a.value);
		for (const [p, v] of wanted) {
			const m = new RegExp(`(\\b${camel(p)}\\s*:\\s*)(["'][^"']*["']|-?[\\d.]+)(?=\\s*[,}])`).exec(text);
			if (!m) return false;
			text = text.replace(m[0], m[1] + JSON.stringify(v));
		}
		return d.splice(at.file, a.value, text);
	}
	if (s.how === "rule") await find(d, f); // so styles near it are looked at first
	if (s.how === "rule" && s.rule) return rule(d, s.rule, wanted, op.state);
	if (s.how === "class" && tw) {
		const states: Record<string, string> = { ":hover": "hover:", ":focus": "focus:", ":focus-visible": "focus-visible:", ":active": "active:", ":disabled": "disabled:" };
		const kinds = new Set(s.tokens.map(variant));
		if (kinds.size > 1 || (op.state && !states[op.state])) return false;
		// One at a time, because they can live in different places: padding in a size table, radius in the base classes.
		for (const w of wanted) {
			const got = await tw.swap(words(f.cls), op.state ? states[op.state] : [...kinds][0] ?? "", [w]);
			if (!got) return false;
			if (!got.add.length && !got.remove.length) continue;
			if (!await (op.only ? classesHere(d, o, got) : classes(d, o, s.home, got.remove, got.add))) return false;
		}
		return true;
	}
	return false;
}

/** Edit an existing rule, wherever in the project it's written. With `state`, its `:hover` twin, which is added next to it if there isn't one. */
export async function rule(d: Draft, want: { selector: string; media?: string; sheet?: string }, wanted: [string, string][], state = ""): Promise<boolean> {
	const withState = (selector: string) => selector.split(",").map(s => s.trim() + state).join(", ");
	const files = await styleFiles(d), top = files[0]?.split("/")[0];
	for (const selector of state ? [withState(want.selector), want.selector] : [want.selector]) {
		let best: { score: number; file: string; span: Span; css: string } | undefined;
		for (const file of files) for (const sheet of sheets(file, (await d.text(file)) ?? "")) {
			const root = parse(sheet.text), got = root && findRule(root, { selector, media: want.media }, wanted[0]?.[0]);
			if (!root || !got) continue;
			const score = got.score + (want.sheet && decodeURIComponent(want.sheet).includes(file) ? 10 : 0) + (file.startsWith(top + "/") ? .5 : 0);
			if (best && best.score >= score) continue;
			let target = got.rule;
			if (selector === want.selector && state) { target = got.rule.clone({ selector: withState(got.rule.selector) }); target.removeAll(); got.rule.after(target); }
			setDecls(target, wanted);
			best = { score, file, span: [sheet.start, sheet.end], css: root.toString() };
		}
		if (best) return d.splice(best.file, best.span, best.css);
	}
	return false;
}
export async function styleFiles(d: Draft) {
	// The ones nearest to the code in question first: a repo can hold old copies and reference pages too.
	const top = new Set([...d.files.keys()].filter(f => !/\.css$/.test(f)).map(f => f.split("/")[0])), near = (f: string) => top.has(f.split("/")[0]) ? 0 : 1;
	const files = (await d.project.files()).toSorted((a, b) => near(a) - near(b)), css = files.filter(f => /\.(css|scss|less)$/.test(f)), other = files.filter(f => /\.(astro|svelte|vue|html?)$/.test(f));
	return other.length > 400 ? css : [...css, ...other];
}

export async function token(d: Draft, name: string, value: string, o: OpFact): Promise<boolean> {
	const at: { file: string; score: number; put: () => boolean }[] = [], live = o.token?.selector ?? ":root";
	for (const file of await styleFiles(d)) for (const sheet of sheets(file, (await d.text(file)) ?? "")) {
		const root = parse(sheet.text);
		for (const t of root ? tokens(root, name) : []) {
			const score = t.where.replace(/\s/g, "") === live.replace(/\s/g, "") ? 3 : /^(:root|@theme|html)/.test(t.where) && /:root|html/.test(live) ? 2 : 0;
			at.push({ file, score, put: () => { t.decl.value = value; return d.splice(file, [sheet.start, sheet.end], root!.toString()); } });
		}
	}
	at.sort((a, b) => b.score - a.score);
	return !!at.length && (at.length === 1 || at[0].score > at[1].score) && at[0].put();
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|nbsp|#(\d+)|#x([\da-f]+));/gi, (_, n, d, x) => d ? String.fromCodePoint(+d) : x ? String.fromCodePoint(parseInt(x, 16)) : ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" } as any)[n.toLowerCase()]);
function written(text: string, was: string, file: string) {
	const lead = /^\s*/.exec(was)![0], tail = /\s*$/.exec(was)![0];
	if (/^\s*\{/.test(was)) return lead + `{${JSON.stringify(text)}}` + tail;
	return lead + (isJsx(file) ? /[{}<>]/.test(text) ? `{${JSON.stringify(text)}}` : text.replace(/&(?=[a-z#])/gi, "&amp;") : text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[{}]/g, c => /\.html?$/.test(file) ? c : c === "{" ? "&#123;" : "&#125;")) + tail;
}

export async function wording(d: Draft, op: Op & { t: "text" }, o: OpFact): Promise<boolean> {
	const f = o.el, old = squash(o.from ?? "");
	if (!f || !old) return false;
	const read = (t: string) => squash(decode(t.replace(/^\s*\{\s*(["'`])([^]*)\1\s*\}\s*$/, "$2")));
	// The words may be written on the element itself, or inside the component tag that renders it.
	for (const [spot, name] of [[f.at], ...f.chain.map(c => [c, c.name])] as [Spot | undefined, string?][]) {
		const at = await find(d, f, spot, name);
		const hit = at?.el.texts.filter(s => read(at.text.slice(...s)) === old) ?? [];
		if (at && hit.length === 1) return d.splice(at.file, hit[0], written(op.text, at.text.slice(...hit[0]), at.file));
		if (at && name) { const prop = at.el.attrs.filter(a => a.kind === "string" && squash(decode(at.text.slice(...a.value!))) === old); if (prop.length === 1 && !/["\\<{]/.test(op.text)) return d.splice(at.file, prop[0].value!, op.text); }
	}
	// Otherwise it comes from data: a list, a JSON file, a translation. Change it there if it's written in exactly one place.
	const all = await quoted(d, old);
	let hits = all;
	if (hits.length > 1) { // t("cards.title") says which of several identical strings it is
		const keys = new Set<string>();
		for (const [spot, name] of [[f.at], ...f.chain.slice(0, 2).map(c => [c, c.name])] as [Spot | undefined, string?][]) {
			const at = await find(d, f, spot, name), code = at ? [...at.el.exprs, ...at.el.attrs.filter(a => a.kind === "expr").map(a => a.value!)].map(s => at.text.slice(...s)).join("\n") : "";
			for (const m of code.matchAll(/\(\s*["'`]([\w.:-]+)["'`]/g)) keys.add(m[1].replace(/^.*:/, ""));
		}
		hits = all.filter(h => { const path = /\.json$/.test(h.file) ? jsonPath(h.text, h.span[0]) : ""; return path && [...keys].some(k => path === k || path.endsWith("." + k)); });
	}
	if (hits.length !== 1) return false;
	const { file, span, quote } = hits[0];
	const safe = quote === ">" ? op.text.replace(/&/g, "&amp;").replace(/</g, "&lt;") : JSON.stringify(op.text).slice(1, -1).replace(/\\"/g, quote === '"' ? '\\"' : '"').replace(/'/g, quote === "'" ? "\\'" : "'").replace(/`/g, quote === "`" ? "\\`" : "`");
	return d.splice(file, span, safe);
}
/** The dotted key of the string value at an offset in a JSON file. */
export function jsonPath(text: string, at: number) {
	const path: string[] = [];
	let depth = 0, key = "";
	for (const m of text.slice(0, at).matchAll(/"((?:[^"\\]|\\.)*)"(\s*:)?|[{}]/g)) {
		if (m[0] === "{") { if (depth++) path.push(key); } else if (m[0] === "}") { depth--; path.pop(); } else if (m[2]) key = m[1];
	}
	return [...path, key].join(".");
}
/** Places the exact words appear as a whole string in the project. */
export async function quoted(d: Draft, words: string) {
	const out: { file: string; span: Span; quote: string; text: string }[] = [], forms = [...new Set([words, JSON.stringify(words).slice(1, -1), words.replace(/'/g, "\\'"), words.replace(/&/g, "&amp;")])];
	for (const file of await d.project.files()) {
		if (!/\.(json|ya?ml|[mc]?[jt]sx?|mdx?|astro|svelte|vue|html?)$/.test(file) || /(^|\/)(package(-lock)?|tsconfig[^/]*|composer)\.json$|lock/.test(file) || /(^|\/)(tests?|__tests__|e2e|fixtures?)\/|\.(test|spec)\./.test(file)) continue;
		const text = d.files.get(file)?.now ?? (await d.project.peek(file)) ?? "";
		for (const form of forms) for (let i = text.indexOf(form); i >= 0; i = text.indexOf(form, i + 1)) {
			const a = text[i - 1], b = text[i + form.length];
			if (!((a === b && /["'`]/.test(a ?? "")) || (a === ">" && b === "<") || (/\.(ya?ml|mdx?)$/.test(file) && /(^|\n)[^\n]*(: |[#>-] )$/.test(text.slice(0, i)) && /[\n\r]|undefined/.test(String(b))))) continue;
			if (out.some(o => o.file === file && o.span[0] === i)) continue;
			if (await d.text(file) !== text) continue; // reads it through the project's rules, so a disallowed file never gets here
			out.push({ file, span: [i, i + form.length], quote: a === b ? a! : a === ">" ? ">" : "", text });
			if (out.length > 12) return out;
		}
	}
	return out;
}

const jsxName: Record<string, string> = { class: "className", for: "htmlFor", tabindex: "tabIndex", autocomplete: "autoComplete", readonly: "readOnly", maxlength: "maxLength", srcset: "srcSet", autoplay: "autoPlay", playsinline: "playsInline" };
export async function attr(d: Draft, op: Op & { t: "attr" }, o: OpFact): Promise<boolean> {
	const f = o.el;
	if (!f || /^on|^data-r$|^style$/i.test(op.name)) return false;
	if (op.name === "class") { const now = words(op.value ?? ""), was = words(f.cls); return classes(d, o, o.style?.home, was.filter(c => !now.includes(c)), now.filter(c => !was.includes(c))); }
	const at = await find(d, f);
	if (!at) return false;
	const names = [op.name, at.m.jsx ? jsxName[op.name] : ""], a = at.el.attrs.find(a => names.includes(a.name)), name = at.m.jsx ? jsxName[op.name] ?? op.name : op.name;
	const value = (op.value ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;");
	if (op.value === null) return !!a && d.splice(at.file, [a.at[0] - (/\s/.test(at.text[a.at[0] - 1]) ? 1 : 0), a.at[1]], "");
	if (a) return a.kind === "string" && d.splice(at.file, a.value!, value);
	if (!/^[a-z]/.test(at.el.name) || at.el.attrs.some(a => a.kind === "expr" && /^(\.\.\.|v-bind)/.test(a.name))) return false;
	const p = at.el.open[0] + 1 + at.el.name.length;
	return d.splice(at.file, [p, p], ` ${name}="${value}"`);
}

/** An element's text with its own line, if it has one to itself. */
function block(text: string, [s, e]: Span): Span {
	const from = text.lastIndexOf("\n", s - 1) + 1, to = text.indexOf("\n", e), end = to < 0 ? text.length : to;
	return text.slice(from, s).trim() || text.slice(e, end).trim() ? [s, e] : [from, to < 0 ? end : end + 1];
}
const indentAt = (text: string, at: number) => /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1))![0];
const reindent = (s: string, from: string, to: string) => s.split("\n").map((l, i) => i && l.startsWith(from) ? to + l.slice(from.length) : l).join("\n");

/** The markup that puts exactly this one element here: its own tag, or the use of the component it's the root of. */
async function place(d: Draft, f: Fact, n: number): Promise<Found | undefined> {
	for (const [spot, name, uses] of [[f.at, undefined, n], ...f.chain.map(c => [c, c.name, c.n ?? 0])] as [Spot | undefined, string | undefined, number][]) {
		const at = uses <= 1 ? await find(d, f, spot, name) : undefined;
		if (at?.el.direct && at.el.parent) return at;
		if (at && !at.el.direct && at.el.parent) return; // inside a condition or a loop, which isn't ours to guess about
	}
}
/** Whether other code goes by this element's id, such as a link to it. Then it's more than this one piece of markup. */
async function lookedFor(d: Draft, at: Found, html = "") {
	// The only use of a component: its import has to go too.
	if (/^[A-Z]/.test(at.el.name) && at.text.split(new RegExp(`<${at.el.name}(?![\\w.-])`)).length === 2) return true;
	const ids = [...new Set([...(html + at.text.slice(...at.el.at)).matchAll(/\sid\s*=\s*["']([\w-]+)["']/g)].map(m => m[1]))].join("|");
	if (!ids) return false;
	const use = new RegExp(`["'\`][^"'\`\\s]*#(?:${ids})["'\`]|getElementById\\(["'\`](?:${ids})["'\`]`);
	if (use.test(at.text.slice(0, at.el.at[0]) + at.text.slice(at.el.at[1]))) return true;
	for (const f of await d.project.files()) if (f !== at.file && /\.([mc]?[jt]sx?|astro|svelte|vue|html?)$/.test(f) && use.test((await d.project.peek(f)) ?? "")) return true;
	return false;
}
export async function remove(d: Draft, o: OpFact): Promise<boolean> {
	const at = o.el && await place(d, o.el, o.n);
	return !!at && !await lookedFor(d, at, o.el!.html) && d.splice(at.file, block(at.text, at.el.at), "");
}
function put(text: string, ref: El, pos: string, html: string, unit: string): { at: number; text: string } | undefined {
	const inside = pos === "start" || pos === "end";
	if (inside && !ref.inner) return;
	const own = indentAt(text, ref.at[0]);
	if (!inside) {
		const line = !text.slice(text.lastIndexOf("\n", ref.at[0] - 1) + 1, ref.at[0]).trim();
		return pos === "before" ? { at: ref.at[0], text: line ? `${html}\n${own}` : html + " " } : { at: ref.at[1], text: line ? `\n${own}${html}` : " " + html };
	}
	const [s, e] = ref.inner!, body = text.slice(s, e);
	if (!body.includes("\n")) return { at: pos === "start" ? s : e, text: html };
	return pos === "start" ? { at: s, text: `\n${own}${unit}${html}` } : { at: s + body.trimEnd().length, text: `\n${own}${unit}${html}` };
}
const unitOf = (text: string) => /\n(\t| {2,8})\S/.exec(text)?.[1] ?? "  ";
export const copy = (d: Draft, op: Op & { t: "copy" }, o: OpFact) => move(d, op, o);
export async function move(d: Draft, op: Op & { t: "move" | "copy" }, o: OpFact): Promise<boolean> {
	const a = o.el && await place(d, o.el, o.n), b = o.ref && await place(d, o.ref, 1);
	if (!a || !b || a.file !== b.file || (a.el.at[0] === b.el.at[0] && op.t === "move")) return false;
	const inside = (p: El, c: El) => p.at[0] <= c.at[0] && c.at[1] <= p.at[1];
	if ((op.t === "move" && inside(a.el, b.el)) || (!/^(start|end)$/.test(op.pos) && !b.el.parent)) return false;
	const text = a.text, from = indentAt(text, a.el.at[0]), unit = unitOf(text), to = indentAt(text, b.el.at[0]) + (/^(start|end)$/.test(op.pos) ? unit : "");
	const into = put(text, b.el, op.pos, reindent(text.slice(...a.el.at), from, to), unit), cut = block(text, a.el.at);
	if (into && op.t === "copy") return !/\sid\s*=/.test(text.slice(...a.el.at)) && d.splice(a.file, [into.at, into.at], into.text);
	if (!into || (into.at > cut[0] && into.at < cut[1])) return false;
	const parts: [Span, string][] = [[cut, ""], [[into.at, into.at], into.text]];
	let out = text;
	for (const [[s, e], t] of parts.sort((x, y) => y[0][0] - x[0][0] || y[0][1] - x[0][1])) out = out.slice(0, s) + t + out.slice(e);
	return d.set(a.file, out);
}
const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
/** Plain HTML as JSX. Undefined when it holds something that has no safe equivalent. */
export function toJsx(html: string): string | undefined {
	if (/\sstyle\s*=|<script|<style/i.test(html)) return;
	return html.replace(/<!--[^]*?-->/g, "").replace(/<([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|[{}]/g, (all, tag?: string, attrs?: string, self?: string) => {
		if (!tag) return `{"${all}"}`;
		const out = attrs!.replace(/([\w:-]+)(\s*=)?/g, (x, name: string, eq = "", at: number) => {
			if ((attrs!.slice(0, at).match(/"/g)?.length ?? 0) % 2 || (attrs!.slice(0, at).match(/'/g)?.length ?? 0) % 2) return x; // inside a value
			return (/^(data-|aria-)/.test(name) ? name : jsxName[name] ?? camel(name.replace(/:/g, "-"))) + eq;
		}).replace(/=\s*([^\s"'>{][^\s>]*)/g, (x, v: string, at: number) => (attrs!.slice(0, at).match(/"/g)?.length ?? 0) % 2 ? x : `="${v}"`);
		return `<${tag}${out}${self || VOID.test(tag.toLowerCase()) ? " /" : ""}>`;
	});
}
/** Give streamed HTML the indentation nobody asked it for. */
function clean(html: string, unit: string) {
	html = html.trim().replace(/\sdata-r="[^"]*"/g, "");
	if (/\n[ \t]/.test(html)) return html;
	let depth = 0;
	return html.split("\n").map(line => {
		const opens = [...line.matchAll(/<([a-zA-Z][\w-]*)[^>]*?(\/?)>/g)].filter(m => !m[2] && !VOID.test(m[1])).length, closes = line.match(/<\//g)?.length ?? 0, out = unit.repeat(Math.max(0, depth - (/^<\//.test(line) ? 1 : 0))) + line;
		depth += opens - closes;
		return out;
	}).join("\n");
}
/** New markup, straight into the source next to where it was asked for. */
export async function insert(d: Draft, op: Op & { t: "insert" }, o: OpFact): Promise<boolean> {
	const inside = /^(start|end)$/.test(op.pos), at = o.el && (inside ? o.n <= 1 ? await find(d, o.el) : undefined : await place(d, o.el, o.n));
	const html = at && (at.m.jsx ? toJsx(clean(op.html, unitOf(at.text))) : clean(op.html, unitOf(at.text)));
	if (!at || !html || (!at.m.jsx && !/\.html?$/.test(at.file) && /[{}]/.test(html))) return false;
	const into = put(at.text, at.el, op.pos, reindent(html, "", indentAt(at.text, at.el.at[0]) + (inside ? unitOf(at.text) : "")), unitOf(at.text));
	return !!into && d.splice(at.file, [into.at, into.at], into.text);
}
/** Swap an element for new markup. */
export async function replace(d: Draft, op: Op & { t: "replace" }, o: OpFact): Promise<boolean> {
	const at = o.el && await place(d, o.el, o.n), html = at && (at.m.jsx ? toJsx(clean(op.html, unitOf(at.text))) : clean(op.html, unitOf(at.text)));
	if (!at || !html) return false;
	// Data, components and handlers aren't in the new markup, so Astra works out what has to stay.
	if (/[{}]|<[A-Z]|\s([oO][nN][\w:]+\s*=|on:|@[\w:]|v-[\w:]|:[\w-]+\s*=|(bind|use|class|transition):)/.test(at.text.slice(...at.el.at))) return false;
	return d.splice(at.file, at.el.at, reindent(html, "", indentAt(at.text, at.el.at[0])));
}
