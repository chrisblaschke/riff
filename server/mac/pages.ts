// "Go to the site with ..." His own browser knows best: the tabs he has open and what he has visited, read from the Mac over
// ssh, plus the text of his own tailnet pages, as what he remembers of a page is often not in its title.
import { NO_MAC, URL_HERE } from "../owner.ts";
import { bare } from "../private.ts";
import { CHROME, eyes, hand, MAC, quoted } from "./warm.ts";

const TAILNET = /^https:\/\/[^/]+\.ts\.net(?::\d+)?\//;
const REPORTS = process.env.RIFF_PAGES_URL ?? "";
export type Tab = { pid: number; window: string; n: number; url: string; title: string };
type Visit = { url: string; title: string; at: number; visits: number };
type Read = { title: string; heads: string; text: string; terms: string; at: number };

async function run(argv: string[], script: string, ms: number, signal?: AbortSignal) {
	const p = Bun.spawn(argv, { stdin: new Blob([script]), stdout: "pipe", stderr: "ignore" }), kill = () => p.kill(), timer = setTimeout(kill, ms);
	signal?.addEventListener("abort", kill, { once: true });
	try { const out = await new Response(p.stdout).text(); signal?.throwIfAborted(); if (await p.exited && !out) throw new Error("couldn't reach his Mac"); return out; }
	finally { clearTimeout(timer); signal?.removeEventListener("abort", kill); }
}
const TABS = CHROME + `const tabs = [];
for (const pid of pids) try { for (const w of Application(pid).windows()) if (w.mode() !== "incognito") { const u = w.tabs.url(), t = w.tabs.title(); u.forEach((url, i) => tabs.push({ pid, window: String(w.id()), n: i + 1, url: url || "", title: (t[i] || "").replace(/\\s+/g, " ") })); } } catch (e) { globalThis.at = 0; }
`;
const HISTORY = (since: number) => `const out = app.doShellScript(${JSON.stringify(`cd "$HOME/Library/Application Support/Google/Chrome" && for d in Default Profile*; do sqlite3 -readonly -separator $'\\t' "file:\${d// /%20}/History?immutable=1" "select cast(last_visit_time/1000000-11644473600 as integer), visit_count, url, replace(replace(replace(title,char(9),' '),char(10),' '),char(13),' ') from urls where url like 'http%' and last_visit_time/1000000-11644473600 > ${Math.floor(since)} order by last_visit_time desc limit 5000" 2>/dev/null; done; true`)});
return { tabs, visits: out.split(/[\\r\\n]+/).filter(Boolean) };`;

let open: Tab[] = [], seenAt = -Infinity, looking: Promise<void> | undefined, newest = 0;
const visits = new Map<string, Visit>();
const pages = new Map<string, Read>();
/** Tabs and history, at most a few seconds old. History only brings what's new since last time. */
export function look(maxAge: number) {
	if (performance.now() - seenAt < maxAge) return Promise.resolve();
	return looking ??= (async () => {
		const first = !newest, r = await eyes.run(TABS + HISTORY(first ? Date.now() / 1000 - 60 * 86_400 : newest - 60), first ? 20_000 : 6000);
		open = r.tabs;
		for (const [at, n, url, title] of r.visits.map((l: string) => l.split("\t")).reverse()) { const old = visits.get(url); newest = Math.max(newest, +at); visits.set(url, { url, title: title || old?.title || "", at: Math.max(+at * 1000, old?.at ?? 0), visits: Math.max(+n, old?.visits ?? 0) }); }
		for (const [url, v] of visits) if (v.at < Date.now() - 60 * 86_400_000) visits.delete(url);
		seenAt = performance.now();
	})().finally(() => { looking = undefined; });
}
const decode = (s: string) => s.replace(/&(?:amp|#38);/g, "&").replace(/&(?:nbsp|#160);/g, " ").replace(/&(?:#39|rsquo|apos);/g, "'").replace(/&quot;/g, '"').replace(/&middot;/g, "·").replace(/&[a-z]+;|&#\w+;/gi, " ");
const plain = (html: string) => decode(html.replace(/<(script|style|svg)\b[^]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
async function get(url: string, type = /html/) {
	const r = await fetch(url, { signal: AbortSignal.timeout(2500), redirect: "manual", headers: { accept: "text/html,*/*" } });
	if (!r.ok || !type.test(r.headers.get("content-type") ?? "") || +(r.headers.get("content-length") ?? 0) > 6e6) { void r.body?.cancel(); throw new Error("not a page"); }
	return r.text();
}
/** Read his own pages in the background, so finding one by what it says takes no time. */
let reading: Promise<void> | undefined;
export function readPages() {
	return reading ??= (async () => {
		if (!MAC) return;
		await look(60_000);
		const list = new Set([...open, ...visits.values()].map(v => v.url.split(/[?#]/)[0]).filter(u => TAILNET.test(u)));
		if (REPORTS) try { for (const [, href] of (await get(REPORTS + "/")).matchAll(/href="([^"#?]+)"/g)) { const u = URL.parse(href, REPORTS + "/")?.href; if (u?.startsWith(REPORTS)) list.add(u); } } catch { /* not up */ }
		try { for (const host of Object.keys(JSON.parse(await run(["tailscale", "serve", "status", "--json"], "", 3000)).Web ?? {})) list.add(`https://${host}/`); } catch { /* no tailscale */ }
		for (const url of pages.keys()) if (!list.has(url)) pages.delete(url);
		// Only addresses that read like pages: never one that could do something.
		const todo = [...list].filter(u => !/\/(?:api|logout|signout|delete|remove|stop|restart|auth)\b|\.(?!html?$)[a-z\d]{1,5}$/i.test(new URL(u).pathname) && !(Date.now() - (pages.get(u)?.at ?? 0) < 20 * 60_000)).slice(0, 800);
		await Promise.all(Array.from({ length: 16 }, async () => {
			for (let url; url = todo.shift();) try {
				const html = await get(url), here = new URL(url).origin;
				let words = plain(html);
				// An app's words are in its code.
				if (words.length < 400) for (const [, src] of [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].slice(0, 3)) {
					const at = URL.parse(src, url); if (at?.origin !== here) continue;
					const code = await get(at.href, /javascript/).catch(() => "");
					words += " " + [...code.slice(0, 3e6).matchAll(/"([^"\\\n]{4,300})"|`([^`\\$]{4,300})`/g)].map(m => m[1] ?? m[2]).filter(s => /[a-z] [a-z]/i.test(s) && !/[{};=]|^[\w-]+(?: [\w-]*[-:\[][^ ]*)+/.test(s)).join(" ").slice(0, 100_000);
				}
				const text = bare(words.slice(0, 200_000));
				pages.set(url, { title: bare(plain(/<title[^>]*>([^<]*)/i.exec(html)?.[1] ?? "")), heads: [...html.matchAll(/<h[12]\b[^>]*>([^]*?)<\/h[12]>/gi)].map(m => bare(plain(m[1]))).filter(Boolean).slice(0, 4).join(" / ").slice(0, 160), text, terms: indexed(text), at: Date.now() });
			} catch { /* gone, or not a page */ }
		}));
	})().finally(() => { reading = undefined; });
}

const numbers = "zero one two three four five six seven eight nine ten eleven twelve".split(" ");
const common = new Set("a an the of with and or to in on for my our your his that this it is was one page site website link tab doc document about we i were from at go open".split(" "));
export const words = (s: string) => (s.toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) ?? []).map(w => numbers.includes(w) ? "" + numbers.indexOf(w) : w.length > 3 ? w.replace(/(?:ies|y)$/, "i").replace(/s$/, "") : w);
// Full pages can be megabytes of text. Tokenize them once when fetched, not on the microphone path.
const indexed = (s: string) => ` ${words(s).join(" ")} `;
export type Known = { url: string; title: string; heads?: string; text?: string; terms?: string; at?: number; open?: boolean; visits?: number };
/** Best first. Several wordings can be given, separated by |. */
export function rank(query: string, known: Known[], now = Date.now()) {
	const asked = query.split("|").map(q => { const all = words(q), good = all.filter(w => !common.has(w)); return good.length ? good : all; }).filter(q => q.length);
	const docs = known.map(k => ({ k, name: indexed(`${k.title} ${k.heads ?? ""} ${readable(k.url)}`), text: k.terms ?? (k.text ? indexed(k.text) : "") }));
	const rare = new Map([...new Set(asked.flat())].map(w => [w, Math.log(1 + docs.length / (1 + docs.filter(d => d.name.includes(` ${w}`) || d.text.includes(` ${w} `)).length))]));
	return docs.map(d => {
		const score = Math.max(0, ...asked.map(q => {
			const hits = q.map(w => (d.name.includes(` ${w}`) ? 3 : d.text.includes(` ${w} `) ? 1.5 : 0) * rare.get(w)!), all = hits.every(Boolean), phrase = q.length > 1 && ` ${q.join(" ")} `;
			return hits.reduce((a, b) => a + b, 0) / q.length * (all ? 1.5 : .6) + (phrase && d.name.includes(phrase) ? 6 : phrase && d.text.includes(phrase) ? 4 : 0);
		}));
		return { ...d.k, score: score && score + (d.k.open ? 1 : 0) + 1.5 / (1 + (now - (d.k.at ?? 0)) / 259_200_000) };
	}).filter(d => d.score > 0).sort((a, b) => b.score - a.score);
}
const ago = (at?: number) => { const h = (Date.now() - (at ?? 0)) / 3_600_000; return !at ? "not visited lately" : h < 1 ? "in the last hour" : h < 24 ? `${Math.round(h)} h ago` : `${Math.round(h / 24)} days ago`; };
const tidy = (s: string, n: number) => bare(s).replace(/\s+/g, " ").trim().slice(0, n);

/** Addresses can hold private things, such as a whole draft email, so Astra gets a short name for each and never sees past the ?. */
const urls = new Map<string, string>();
const named = (url: string) => { const id = "w" + Bun.hash(url).toString(36).slice(-6); urls.delete(id); urls.set(id, url); if (urls.size > 5000) urls.delete(urls.keys().next().value!); const u = URL.parse(url); return `${id} ${u ? (u.host + u.pathname.replace(/\/$/, "")).slice(0, 90) + (u.search ? "?…" : "") : bare(url).split(/[?#]/)[0].slice(0, 60)}`; };

export const pageLine = (title: string, url: string, when: string) => `${tidy(title, 90) || "(no title)"} — ${named(url)} (${when})`;
export const pageAddress = (page: string) => urls.get(page.trim().split(" ")[0]) ?? page;

const readable = (url: string) => { try { return decodeURIComponent(url); } catch { return url; } }; // old sites have addresses in other encodings

/** What's in his tabs now, for Astra to know without asking. */
export const openTabs = () => { if (MAC) void look(4000).catch(() => {}); return open.slice(0, 30).map(t => `${tidy(t.title, 70)} — ${named(t.url)}`).join("\n"); };

/** Everything there is: his tabs, what he visited and his own pages, once each. */
export function known(): Known[] {
	const all = new Map<string, Known>();
	for (const v of visits.values()) { const url = v.url.split("#")[0], old = all.get(url); if (!old) all.set(url, { url, title: v.title, at: v.at, visits: v.visits }); else { old.at = Math.max(old.at!, v.at); old.title ||= v.title; } }
	for (const [url, p] of pages) { const old = all.get(url); all.set(url, { url, title: p.title || old?.title || "", heads: p.heads, text: p.text, terms: p.terms, at: old?.at }); }
	for (const t of open) { const url = t.url.split("#")[0], old = all.get(url); all.delete(url); all.set(t.url, { ...old, url: t.url, title: t.title || old?.title || "", at: Date.now(), open: true }); }
	return [...all.values()].filter(k => k.open || !/^https?:\/\/(?:www\.)?google\.\w+\/search/.test(k.url));
}

export async function findPage(query: string, signal: AbortSignal): Promise<{ out: string; failed?: boolean }> {
	const fresh = await Promise.race([look(4000).then(() => true, () => false), Bun.sleep(2500).then(() => false)]);
	signal.throwIfAborted();
	if (reading && !pages.size) await Promise.race([reading, Bun.sleep(1500)]);
	signal.throwIfAborted();
	const all = known(), seen = new Set<string>();
	// Ten versions of one page are one answer, the likeliest of them.
	const once = <T extends Known>(list: T[]) => list.filter(k => { const key = k.title.toLowerCase() || k.url; return !seen.has(key) && seen.add(key); });
	const line = (k: Known, more = "") => pageLine(k.title, k.url, k.open ? "open now" : ago(k.at)) + more;
	const first = query.split("|").flatMap(q => words(q)).filter(w => !common.has(w) && !/^\d$/.test(w));
	const quote = (k: Known) => { const i = k.text ? k.text.toLowerCase().search(new RegExp(`\\b(?:${first.map(w => w.replace(/[^\p{L}\p{N}]/gu, "")).join("|") || "$^"})`, "u")) : -1; return i < 0 ? "" : ` “…${tidy(k.text!.slice(Math.max(0, i - 40), i + 80), 120)}…”`; };
	const best = once(rank(query, all)).slice(0, 8).map(k => line(k, quote(k)));
	const recent = once(all.filter(k => k.at && Date.now() - k.at < 4 * 86_400_000).sort((a, b) => b.at! - a.at!)).slice(0, 30).map(k => line(k, k.heads ? ` [${tidy(k.heads, 100)}]` : ""));
	return { out: `${fresh ? "" : "His Mac's browser didn't answer, so this may be out of date.\n"}BEST MATCHES (data)\n${best.join("\n") || "none"}\n\nOTHER PAGES FROM THE LAST FEW DAYS (data)\n${recent.join("\n") || "none"}` };
}

const CHAT = process.env.RIFF_CHAT_URL ?? URL_HERE + "/chat";
/** `frame` is the screen he named. The page gets its own window there, so his other tabs stay where they are. */
export async function openPage(url: string, signal: AbortSignal, frame?: number[]): Promise<{ out: string; failed?: boolean }> {
	if (url.trim() === "chat") url = CHAT;
	const id = url.trim().split(" ")[0], to = URL.parse(pageAddress(url));
	if (!to && /^w[a-z\d]{5,6}$/.test(id)) return { failed: true, out: "That id is from a while ago. Use find_page to get it again." };
	if (!to || !(/^https?:$/.test(to.protocol) || open.some(t => t.url === to.href)) || to.username || to.password) return { failed: true, out: "That isn't a web address." };
	const title = [...open, ...visits.values()].find(v => v.url === to.href || v.url.split("#")[0] === to.href)?.title, which = `${title ? tidy(title, 90) + " — " : ""}${named(to.href)}`;
	if (process.env.RIFF_OPEN === "0") return { out: `Opened: ${which}` };
	if (!MAC) return { failed: true, out: NO_MAC };
	signal.throwIfAborted();
	// The tab that's already open, if there is one. Otherwise a new one in the window he used last.
	const out = await hand.run(CHROME + `const want = ${JSON.stringify(to.href)}, on = ${JSON.stringify(frame?.every(Number.isFinite) ? frame : null)}, bare = u => (u || "").replace(/#.*$/, "").replace(/\\/$/, "");
let did = "";
if (on && pids.length) try { const c = Application(pids[0]), w = c.Window().make(); w.activeTab.url = want; did = "new"; try { w.bounds = { x: on[0] + on[2] * .1, y: on[1] + on[3] * .1, width: on[2] * .8, height: on[3] * .8 }; c.activate(); } catch (e) {} } catch (e) { globalThis.at = 0; }
if (!did) for (const exact of [true, false]) for (const pid of pids) if (!did) try { const c = Application(pid); for (const w of c.windows()) { if (did || w.mode() === "incognito") continue; const i = w.tabs.url().findIndex(u => exact ? u === want : !want.includes("#") && bare(u) === bare(want)); if (i >= 0) { w.activeTabIndex = i + 1; w.index = 1; c.activate(); did = "tab"; } } } catch (e) {}
if (!did && pids.length) try { const c = Application(pids[0]), w = c.windows().find(w => w.mode() !== "incognito"); if (w) w.tabs.push(new c.Tab({ url: want })); else { c.Window().make(); c.windows[0].activeTab.url = want; } did = "new"; try { c.activate(); } catch (e) {} } catch (e) {}
if (!did) { globalThis.at = 0; app.doShellScript("open -a 'Google Chrome' " + ${JSON.stringify(quoted(to.href))}); }
return did;`, 6000);
	signal.throwIfAborted(); seenAt = -Infinity;
	return { out: out === "tab" ? `Switched to the tab he already had open: ${which}` : `${out ? "Opened in a new tab" : "Opened in Chrome"}: ${which}` };
}
