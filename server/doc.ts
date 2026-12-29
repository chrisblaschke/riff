// The page. Immutable value: every edit makes a new Doc, so undo, replay and speculation are just "keep the old one".
import { mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import postcss, { type AtRule, type Container, type Rule } from "postcss";
import type { Op } from "./ops.ts";

export type Tweak = { name: string; min: number; max: number; unit: string; label: string };
export type Doc = { title: string; fonts: string[]; css: string; body: string; tweaks: Tweak[]; edits?: Edit[] };
/** On a real site the page isn't ours to hold, so the document is just the list of changes made to it. */
export type Edit = { n: number; ops: Op[] };
/** What visibly changed, for the on-page label and for the model's memory. */
export type Change = { target: string; prop: string; from?: string; to?: string; /** How many elements a change to shared code affects. */ reach?: number; /** Only this one of the elements that share its code. */ only?: boolean };

export const blank: Doc = { title: "Untitled", fonts: [], css: "", body: "", tweaks: [] };
const dom = (body: string) => parseHTML(`<!doctype html><html><head></head><body>${body}</body></html>`).document;

/** Give every element a handle the model and the pointer can both name. Deterministic, so replays keep the same ids. */
function stamp(roots: Iterable<Element>, next: () => string, first?: string) {
	for (const root of roots) for (const el of [root, ...root.querySelectorAll("*")]) {
		if (el.closest("svg") && el.tagName.toLowerCase() !== "svg") continue;
		el.setAttribute("data-r", first ?? next());
		first = undefined;
	}
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
/** The browser writes `h1,h2:before` as `h1, h2::before`, so rules are matched without regard to such spelling. */
const flat = (s: string) => squash(s).replace(/\s*([,>+~(])\s*/g, "$1").replace(/:\s+/g, ":").replace(/\s+\)/g, ")").replace(/::(?=before|after|first-l)/g, ":");

function mergeCss(into: Container, from: Container, changes: Change[], scope = "") {
	for (const node of from.nodes ?? []) {
		if (node.type === "rule") {
			const rule = node as Rule, sel = squash(rule.selector), key = flat(sel);
			let same: Rule | undefined;
			into.each(n => { if (n.type === "rule" && flat((n as Rule).selector) === key) same = n as Rule; });
			if (!same) { into.append(same = postcss.rule({ selector: rule.selector })); }
			rule.each(d => {
				if (d.type !== "decl") { if (d.type !== "comment") same!.append(d.clone()); return; }
				let old: string | undefined;
				same!.each(o => { if (o.type === "decl" && o.prop === d.prop) { old = o.value; o.remove(); } });
				if (d.value !== "delete") same!.append(d.clone());
				if (old !== d.value) changes.push({ target: scope + sel, prop: d.prop, from: old, to: d.value === "delete" ? undefined : d.value });
			});
			if (!same.nodes.length) same.remove();
		} else if (node.type === "atrule") {
			const at = node as AtRule, key = at.name + flat(at.params);
			let same: AtRule | undefined;
			into.each(n => { if (n.type === "atrule" && (n as AtRule).name + flat((n as AtRule).params) === key) same = n as AtRule; });
			if (at.name === "import" || at.name === "charset") continue;
			if (!same || /keyframes|font-face|property/.test(at.name)) { same?.remove(); into.append(at.clone()); changes.push({ target: scope + `@${at.name} ${squash(at.params)}`, prop: "rules", to: "added" }); }
			else mergeCss(same, at, changes, `@${at.name} ${at.params} `);
		}
	}
}

/** Change some words inside an element that also holds line breaks, emphasis or icons. */
function swapText(el: Element, old: string, text: string) {
	const nodes: Node[] = [], walk = (n: Node) => { for (const c of n.childNodes) c.nodeType === 3 ? nodes.push(c) : walk(c); };
	walk(el);
	const whole = nodes.find(n => squash(n.nodeValue ?? "") === squash(old)), part = whole ?? nodes.find(n => squash(n.nodeValue ?? "").includes(squash(old)));
	if (!part) return;
	const was = part.nodeValue!;
	part.nodeValue = /^\s*/.exec(was)![0] + squash(was).replace(squash(old), () => text) + /\s*$/.exec(was)![0];
}

export function applyOps(doc: Doc, ops: Op[], prefix: string, changes: Change[] = []): Doc {
	if (!ops.length) return doc;
	const out = { ...doc }, document = dom(doc.body), body = document.body;
	const css = postcss.parse(doc.css);
	let n = 0, touched = false;
	const next = () => `${prefix}-${++n}`;
	const find = (id: string) => id === "body" ? body : body.querySelector(id[0] === "." ? id : `[data-r="${id}"]`);
	const fragment = (html: string) => [...dom(html).body.childNodes].map(c => document.importNode(c, true));
	const elements = (nodes: Node[]) => nodes.filter(x => x.nodeType === 1) as Element[];
	const place = (el: Element, pos: string, nodes: Node[]) => {
		if (el === body && (pos === "before" || pos === "after")) pos = pos === "before" ? "start" : "end";
		if (pos === "before") el.before(...nodes); else if (pos === "after") el.after(...nodes);
		else if (pos === "start") el.prepend(...nodes); else el.append(...nodes);
	};
	for (const op of ops) try {
		if (op.t === "css") mergeCss(css, postcss.parse(op.css.replace(/<\/style/gi, "")), changes);
		else if (op.t === "font") { if (!out.fonts.includes(op.spec)) { out.fonts = [...out.fonts, op.spec]; changes.push({ target: "page", prop: "font", to: op.spec }); } }
		else if (op.t === "title") { changes.push({ target: "page", prop: "title", from: doc.title, to: op.text }); out.title = op.text; }
		else if (op.t === "tweak") { const { t, ...tweak } = op; out.tweaks = [...out.tweaks.filter(x => x.name !== op.name), tweak]; changes.push({ target: "page", prop: "slider", to: op.label }); }
		else if (op.t === "page") {
			const nodes = fragment(op.html);
			stamp(elements(nodes), next);
			body.replaceChildren(...nodes);
			touched = true;
			changes.push({ target: "body", prop: "page" });
		} else {
			const el = find(op.id);
			if (!el) continue;
			touched = true;
			if (op.t === "text") {
				changes.push({ target: `@${el.getAttribute("data-r") ?? op.id}`, prop: "text", from: op.old ?? squash(el.textContent ?? "").slice(0, 80), to: op.text });
				if (op.old !== undefined) { swapText(el, op.old, op.text); continue; }
				// Keep icons and wrappers: replace the element's own text when it has some.
				const own = [...el.childNodes].filter(c => c.nodeType === 3 && c.textContent?.trim());
				if (own.length && el.children.length) { own[0].textContent = op.text; own.slice(1).forEach(c => c.remove()); }
				else el.textContent = op.text;
			} else if (op.t === "style") {
				// On pages Riff made, a one-element style is an inline style. Sites handle this op themselves (server/apps/).
				if (op.state) continue;
				const inline = postcss.parse(`x{${el.getAttribute("style") ?? ""}}`), merged: Change[] = [];
				mergeCss(inline, postcss.parse(`x{${op.css}}`), merged);
				changes.push(...merged.map(c => ({ ...c, target: `@${el.getAttribute("data-r") ?? op.id}` })));
				el.setAttribute("style", inline.first?.type === "rule" ? inline.first.nodes.join("; ") : "");
			} else if (op.t === "code") continue;
			else if (op.t === "attr") {
				if (op.name === "data-r" || /^on/i.test(op.name)) continue;
				changes.push({ target: `@${el.getAttribute("data-r") ?? op.id}`, prop: op.name, from: el.getAttribute(op.name) ?? undefined, to: op.value ?? undefined });
				if (op.value === null) el.removeAttribute(op.name); else el.setAttribute(op.name, op.value);
			} else if (op.t === "remove") {
				changes.push({ target: `@${el.getAttribute("data-r") ?? op.id}`, prop: "removed", from: squash(el.textContent ?? "").slice(0, 60) });
				if (el !== body) el.remove();
			} else if (op.t === "move" || op.t === "copy") {
				const ref = find(op.ref);
				if (!ref || el === body || (op.t === "move" && el.contains(ref))) continue;
				const node = op.t === "copy" ? el.cloneNode(true) as Element : el;
				if (node !== el) { node.removeAttribute("id"); stamp([node], next); }
				place(ref, op.pos, [node]);
				changes.push({ target: `@${node.getAttribute("data-r") ?? op.id}`, prop: op.t === "copy" ? "added" : "moved", to: `${op.pos} @${op.ref}` });
			} else {
				const nodes = fragment(op.html);
				if (!nodes.length) continue;
				if (op.t === "replace") { stamp(elements(nodes), next, el.getAttribute("data-r") ?? undefined); el.replaceWith(...nodes); }
				else { stamp(elements(nodes), next); place(el, op.pos, nodes); }
				changes.push({ target: elements(nodes)[0] ? `@${elements(nodes)[0].getAttribute("data-r")}` : `@${op.id}`, prop: op.t === "insert" ? "added" : "replaced" });
			}
		}
	} catch (e) { console.warn("skipped edit", op.t, (e as Error).message); }
	out.css = css.toString();
	if (touched) out.body = body.innerHTML;
	return out;
}

export const fontLink = (fonts: string[]) => fonts.length ? `https://fonts.googleapis.com/css2?${fonts.map(f => `family=${f.trim().replaceAll(" ", "+")}`).join("&")}&display=swap` : "";
const escape = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function toHtml(doc: Doc, inline = false, handles = false) {
	const link = fontLink(doc.fonts);
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(doc.title)}</title>${link ? `\n<link rel="stylesheet" href="${escape(link)}">` : ""}
${inline ? `<style>${doc.css}</style>` : `<link rel="stylesheet" href="style.css">`}
</head>
<body>
${handles ? doc.body : doc.body.replace(/ data-r="[^"]*"/g, "")}
</body>
</html>
`;
}

/** The page's own photos put inside it, so one file is all of it. */
export async function withMedia(html: string, dir?: string) {
	for (const name of dir ? new Set([...html.matchAll(/\bmedia\/([\w-]+\.(?:webp|svg|gif|mp4))/g)].map(m => m[1])) : []) {
		const file = Bun.file(join(dir!, "media", name));
		if (await file.exists()) html = html.replaceAll(`media/${name}`, `data:${file.type};base64,${Buffer.from(await file.arrayBuffer()).toString("base64")}`);
	}
	return html;
}

export async function save(dir: string, doc: Doc, message: string) {
	await mkdir(dir, { recursive: true });
	for (const [name, data] of [["index.html", toHtml(doc)], ["style.css", doc.css], ["riff.json", JSON.stringify({ fonts: doc.fonts, tweaks: doc.tweaks }, null, "\t") + "\n"]]) {
		await Bun.write(join(dir, name + ".tmp"), data);
		await rename(join(dir, name + ".tmp"), join(dir, name));
	}
	const git = async (...args: string[]) => {
		const p = Bun.spawn(["git", "-C", dir, ...args], { stdout: "ignore", stderr: "pipe" });
		return { code: await p.exited, why: (await new Response(p.stderr).text()).trim() };
	};
	const must = async (...args: string[]) => { const r = await git(...args); if (r.code) throw new Error(`the page is saved, but its history isn't: git ${args[0]} said "${r.why.slice(0, 160)}"`); };
	if (!await Bun.file(join(dir, ".git/HEAD")).exists()) await must("init", "-q", "-b", "main");
	await must("add", "index.html", "style.css", "riff.json", ...((await stat(join(dir, "media")).catch(() => undefined)) ? ["media"] : []));
	if ((await git("diff", "--cached", "--quiet")).code) await must("commit", "-q", "-m", message.slice(0, 200) || "Edit");
}

export async function load(dir: string): Promise<Doc> {
	const html = Bun.file(join(dir, "index.html"));
	if (!await html.exists()) return blank;
	const { document } = parseHTML(await html.text()), css = Bun.file(join(dir, "style.css")), meta = Bun.file(join(dir, "riff.json"));
	let n = 0;
	stamp(document.body.children, () => `${++n}`);
	const { fonts = [], tweaks = [] } = await meta.exists() ? await meta.json() : {};
	return { title: document.title || "Untitled", fonts, tweaks, css: await css.exists() ? await css.text() : "", body: document.body.innerHTML.trim() };
}
