// Runs inside the previewed page, in an opaque origin: paints what the server says and starts the editor on it.
// On a real site it runs in the extension's isolated world instead, where client/site.ts shows the changes.
import { startEditor } from "./editor/index.ts";
import { own } from "./editor/styles.ts";
import { mountReplies } from "./replies.ts";
import { attach } from "./site.ts";
import { sync } from "./sync.ts";
import { Phone, show as goTo, spot } from "./phone.ts";
type Doc = { title: string; fonts: string[]; css: string; body: string; writing: boolean; edited?: Record<string, number>; tweaks?: { name: string; label: string }[] };

const css = document.getElementById("riff-css")!, fonts = document.getElementById("riff-fonts") as HTMLLinkElement;
let port: MessagePort | undefined, post: ((m: object) => void) | undefined;
const tell = (m: object) => post?.(m);
let first = true, frozen: Doc | undefined, latest: Doc | undefined, calm = 0, ran = "", body = "";

let editor: ReturnType<typeof startEditor>, replies: ReturnType<typeof mountReplies>, phone: Phone | undefined, ready = () => {};
/** Set when this page is someone's real site, not one Riff made. Riff's own elements wait until the site has settled. */
const site = typeof chrome !== "undefined" && chrome.runtime?.id ? attach(m => { tell(m); if ((m as any).type === "here") editor?.resay(); }, () => { site!.sheets.forEach(s => own.add(s)); open(); ready(); }) : undefined;
if (!site) open();
function open() {
	// 104: the studio's bar floats over the bottom of the page, and shows that Riff is listening.
	editor = startEditor({ send: tell, site, foot: 104, repaint: () => { if (latest && !frozen && !site) paint(latest); } });
	replies = mountReplies(editor.root, { find: editor.locate, send: tell, bottom: 104, quiet: true, label: token => latest?.tweaks?.find(t => t.name === token)?.label });
	if (site) phone = new Phone(editor.root, { send: tell, describe: site.describe, left: editor.left, hot: () => site!.hot });
	else addEventListener("scroll", () => tell({ type: "spot", spot: spot() }), { passive: true }); // the studio has the phone view of these
	editor.follow(el => { replies.point(el); replies.place(); });
}
function paint(d: Doc) {
	const link = d.fonts.length ? `https://fonts.googleapis.com/css2?${d.fonts.map(f => `family=${f.trim().replaceAll(" ", "+")}`).join("&")}&display=swap` : "";
	if ((fonts.getAttribute("href") ?? "") !== link) link ? fonts.setAttribute("href", link) : fonts.removeAttribute("href");
	document.title = d.title;
	const sheet = d.css + `\n.riff-ease body, .riff-ease body * { transition: color .12s, background-color .12s, border-color .12s, border-radius .12s, font-size .12s, line-height .12s, letter-spacing .12s, padding .12s, margin .12s, gap .12s, width .12s, height .12s, max-width .12s, transform .12s, box-shadow .12s, opacity .12s !important; }`, moved = css.textContent !== sheet;
	// Ease small edits so the eye can follow them. Skip it while a whole page is streaming in, or while a hand is on it.
	if (editor.busy) document.documentElement.classList.remove("riff-ease");
	else if (!first && moved && !matchMedia("(prefers-reduced-motion:reduce)").matches) {
		document.documentElement.classList.add("riff-ease");
		clearTimeout(calm);
		calm = window.setTimeout(() => document.documentElement.classList.remove("riff-ease"), 180);
	}
	// Hand edits change the live rules without changing this text, so it's always written again when there are any.
	if (moved || editor.busy) css.textContent = sheet;
	const next = new DOMParser().parseFromString(d.body, "text/html").body, code = [...next.querySelectorAll("script")].map(s => s.textContent).join("\n;\n");
	if (!editor.typing) sync(document.body, next);
	first = false;
	// Parsed scripts don't run on their own. Run the page's once it's complete, and start clean when they change.
	if (!d.writing && !frozen && code !== ran) {
		if (ran) return location.reload();
		ran = code;
		const s = document.createElement("script");
		s.textContent = `(() => {${code}\n})()`;
		document.head.append(s); s.remove();
	}
	if (!frozen) editor.painted(d.edited, moved || body !== d.body, d.writing);
	body = d.body;
	tell({ type: "painted", empty: !d.body.trim() });
}

addEventListener("message", function take(e) {
	if (port || e.source !== parent || e.data !== "riff-port") return;
	e.stopImmediatePropagation();
	removeEventListener("message", take);
	join(e.ports[0]);
});
/** The extension hands its port over directly, once the site has settled. */
export function join(p: MessagePort) { port = p; post = p.postMessage.bind(p); p.onmessage = e => receive(e.data); }
export const settled = new Promise<void>(ok => ready = ok);
export function disconnectSite() {
	port?.close(); post = undefined; phone?.open(false);
	editor?.receive({ type: "mode", mode: "watch" });
	site?.stop();
}
/** Hand edits the server now has come off first, so the site's layer sees the page without them. */
const show = (d: any) => { if (!site) return paint(d); editor.arrived(d.edited); site.paint(d); editor.painted(d.edited, true, d.writing); };
function receive(m: any) {
	if (m.type === "look") { editor?.resay(); phone?.resay(); }
	if (m.type === "phone") return phone?.open(m.on);
	if (m.type === "spot") return goTo(document, m.spot);
	if (m.type === "site" && /^(saved|undone)$/.test(m.state)) phone?.saved();
	if (site?.receive(m)) return;
	if (m.type === "doc") { latest = m; if (!frozen) show(m); }
	else if (m.type === "compare") { frozen = m.doc; if (frozen ?? latest) show(frozen ?? latest!); }
	else {
		if (site && m.type === "changes") for (const c of m.changes) { const s = site.note(c.target, c.prop); c.from ??= s.from; c.n = s.n; }
		editor.receive(m, latest?.writing); replies.receive(m);
	}
}
// Links and forms don't leave a page Riff made, even in Use mode.
if (!site) for (const type of ["click", "submit"]) addEventListener(type, e => { if (type === "submit" || (e.target as Element).closest?.("a[href]:not([href^='#'])")) e.preventDefault(); }, true);
