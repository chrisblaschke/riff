import { Brain } from "./mac/brain.ts";
import { history } from "./mac/chat.ts";
import { warmHands } from "./mac/hands.ts";
import { openTabs, readPages } from "./mac/pages.ts";
import { warmPlaces } from "./mac/places.ts";
import { liveWorker, Worker } from "./mac/worker.ts";
import { askText } from "./azure.ts";
import { LiveSession } from "./live.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { readdir } from "node:fs/promises";
import type { ServerWebSocket } from "bun";
import { cool, hears, warm } from "./astra.ts";
import { Engine, projectDir, type MacEdit } from "./engine.ts";
import { MacSession } from "./mac/session.ts";
import { Tabs } from "./mac/tabs.ts";
import { address, destination, Hovers, websiteIntent, whole, type Tab, type Websites } from "./mac/website.ts";
import { warmSpeaker } from "./mac/speaker.ts";
import { listening } from "./ears/index.ts";
import { warmShortcuts } from "./mac/shortcuts.ts";
import { owner, peer, agentRequest } from "./t3/http.ts";
import { macRequest } from "./mac/helper.ts";
import { toHtml, withMedia } from "./doc.ts";
import { forWeb } from "./media.ts";
import { rest, wake } from "./pocket.ts";
import { build as buildExtension, ID } from "../extension/build.ts";
import { home, loopback, remember, resolveSite, running, search, sharedPage, type Site } from "./apps/find.ts";
import { SitePage } from "./apps/site.ts";

const PORT = Number(process.env.PORT ?? 18470), ROOT = process.env.RIFF_PROJECTS ?? homedir() + "/riff-projects";
// Requests spend the owner's ChatGPT allowance, so only these tailnet logins may connect.
const USERS = (process.env.RIFF_USERS ?? "").split(",").map(u => u.trim()).filter(Boolean);
const root = import.meta.dir + "/..";

/** `site` is the address of a real site open in the browser extension. It has no session until we know its folder. */
type Client = { project: string; mac?: boolean; /** The extension, saying what each open tab can do. */ tabs?: boolean; page?: ReturnType<Tabs["connect"]>; deaf?: () => void; live?: boolean; site?: string; near?: boolean; ear?: boolean; /** When sound last came from its microphone, and when they last started talking, typed or chose there. */ heard?: number; turn?: number; /** Settles once we know the folder, or that we have to ask. */ joined?: Promise<void>; outline?: any; /** Folders we offered them. */ offered?: string[]; used?: number; hover?: Hovers; pin?: string; /** Chrome's number for the tab. */ tab?: string; /** Drags that haven't finished. */ drags?: Set<string> };
type Session = { engine: Promise<Engine>; ready?: Engine; clients: Set<ServerWebSocket<Client>>; /** The tab of a real site that's in use. */ tab?: string; resting?: Timer };
const engines = new Map<string, Session>();
/** Handles on a real site only mean something in the tab they came from. */
function forTab(m: any, tab: string | undefined, active: string | undefined): object | undefined {
	if (m.type === "query") return tab === m.tab ? m : undefined;
	if (m.type === "doc") return { ...m, edits: m.edits?.filter((e: any) => e.landed || !e.tab || e.tab === tab) };
	if (tab === active) return m;
	return m.type === "ask" ? { ...m, at: undefined } : /^(aim|changes|say|phone)$/.test(m.type) ? undefined : m;
}
/** Point Riff at the tab they've just used. */
async function use(ws: ServerWebSocket<Client>, s: Session) {
	if (ws.data.ear || !ws.data.tab) return;
	ws.data.used = Date.now();
	// The microphone knows only the site, and two pages of one site can be different projects, so it follows the page in use.
	for (const o of engines.values()) if (o !== s) for (const c of [...o.clients]) if (c.data.ear && c.data.site === ws.data.site) { (await o.engine).hush(); o.clients.delete(c); c.data.project = ws.data.project; s.clients.add(c); }
	if (s.tab === ws.data.tab) return;
	s.tab = ws.data.tab;
	const e = await s.engine;
	if (s.tab !== ws.data.tab) return;
	e.moved(s.tab);
	if (ws.data.outline) e.page.receive?.(ws.data.outline);
}
let audioCheck: ReturnType<typeof hears> | undefined;
let mac: { socket: ServerWebSocket<Client>; session: MacSession } | undefined;
let live: { socket: ServerWebSocket<Client>; session: LiveSession } | undefined;
/** One of the Mac apps is listening, so web pages leave the microphone and the talking to it. */
const appListens = () => !!mac?.session.listening || !!live?.session.on;
// Only real extension pages participate, never a preview, an ear or an
// unjoined socket. Match the full origin + path, not just the project.
const siteClients = new Set<ServerWebSocket<Client>>(), /** When a page of each site last came or went, which is what a reload looks like. */ siteMoved = new Map<string, number>();
function macState(ws: ServerWebSocket<Client>) {
	ws.send(JSON.stringify({ type: "mac", connected: appListens() }));
}
function offerFolder(ws: ServerWebSocket<Client>) {
	const roots = ws.data.offered;
	if (!roots || ws.readyState !== 1) return;
	if (mac?.session.listening) {
		ws.send(JSON.stringify({ type: "ask", id: 0 }));
		mac.session.folderChanged();
	} else ws.send(JSON.stringify({ type: "ask", id: 1, question: "Which copy of this site’s code should I change?", options: folderOptions(roots), now: 0 }));
}
function folderOptions(roots: string[]) { return [...roots.map(p => p.replace(homedir(), "~")), "Somewhere else"]; }
function chooseFolder(ws: ServerWebSocket<Client>, index: number) {
	const roots = ws.data.offered;
	if (!roots || !Number.isInteger(index) || index < 0 || index > roots.length || ws.readyState !== 1) return;
	ws.data.offered = undefined;
	ws.send(JSON.stringify({ type: "ask", id: 0 }));
	if (roots[index]) ws.data.joined = joinSite(ws, roots[index]);
	else ws.send(JSON.stringify({ type: "folder" }));
}
const tabs = new Tabs();
function listeningChanged() {
	tabs.listen(!!mac?.session.listening);
	for (const c of siteClients) { macState(c); offerFolder(c); }
	if (appListens()) for (const s of engines.values()) {
		if ([...s.clients].some(c => c.data.ear || (live?.session.on && c.data.heard))) s.ready?.leaveEar();
	}
}
const websites: Websites = {
	intent: websiteIntent,
	async stop() {
		const saved = new Map<string, Set<number>>();
		await Promise.all([...engines].map(async ([project, s]) => {
			if (s.ready?.page.stopMac) saved.set(project, await s.ready.stopMac());
		}));
		return saved;
	},
	folder(view) {
		const url = address(view?.front?.window?.url);
		if (!url) return;
		const matches = [...siteClients].filter(c => c.readyState === 1 && c.data.site === new URL(url).origin && address(c.data.outline?.url) === url);
		if (matches.length !== 1) return;
		const ws = matches[0], roots = ws.data.offered;
		if (roots) return { identity: roots, options: folderOptions(roots), choose(n) {
			if (ws.data.offered === roots) chooseFolder(ws, n);
		} };
	},
	approval(project, n) {
		const page = engines.get(project)?.ready?.page, held = page?.held;
		if (held && (held as { n: number }).n === n) return () => { if (page.held === held) page.allow?.(held); };
	},
	loading(view) {
		const url = address(view?.front?.window?.url), site = url && new URL(url).origin;
		// Connected isn't enough: it's back once it can be edited, or once only he can say which folder it is.
		return !!site && Date.now() - (siteMoved.get(site) ?? 0) < 4000 && ![...siteClients].some(c => c.data.site === site && address(c.data.outline?.url) === url && (c.data.offered || engines.get(c.data.project)?.ready && engines.get(c.data.project)!.clients.has(c)));
	},
	find(view, by) {
		const tabs: Tab[] = [];
		for (const [project, s] of engines) {
			const engine = s.ready;
			if (!engine) continue;
			for (const ws of s.clients) {
				const { tab, site: origin, ear, outline, used } = ws.data;
				if (!tab || !origin || ear || ws.readyState !== 1) continue;
				const url = address(outline?.url);
				if (!url || new URL(url).origin !== origin) continue;
				const edit: MacEdit = { by }, page = by ? whole(outline?.url) : undefined, at = page ?? url;
				let selected = "";
				tabs.push({
					identity: ws, gone: () => ws.readyState !== 1, project, tab, url, page, used: used ?? 0, owns: n => edit.n === n,
					pointing: (start, end) => ws.data.pin ?? (ws.data.hover?.url === url ? ws.data.hover.text(start, end) : ""),
					pick(id, n) {
						const q = engine.speech.open;
						if (s.tab !== tab || q?.id !== id || q.layer !== edit.n || !q.options[n - 1]) return;
						engine.pick(id, n, selected, edit);
						edit.n = engine.lastEdit;
					},
					stop() { if (edit.n !== undefined && engine.speech.open?.layer === edit.n) engine.dismiss(engine.speech.open.id); },
					undo() {
						if (edit.n === undefined || engine.lastEdit !== edit.n) return false;
						engine.undo(); edit.n = undefined; return true;
					},
					media: m => engine.page.media(m),
					describe: () => engine.describe(), undoLast: () => engine.undoMac(at, by), undoSome: n => engine.undoMacs(n, at, by),
					async live(words, pointing, signal, gate, publish) {
						edit.publish = publish; edit.ask = input => askText({ ...input, model: process.env.RIFF_LIVE_MODEL });
						await use(ws, s);
						return engine.live(words, pointing, edit, signal, { url: at, gate, current: () => s.tab === tab && engine.page.tab === tab });
					},
					cancel: async () => edit.n !== undefined && (await engine.stopMac(edit.n, by)).has(edit.n),
					async apply(ops, words, pointing, current, signal) {
						if (!current()) return;
						await use(ws, s);
						if (!current() || s.tab !== tab || engine.page.tab !== tab) return;
						selected = pointing;
						return engine.apply(ops, words, pointing, edit, signal, () => current() && s.tab === tab, url);
					},
					prepare: (input, pointing, signal) => s.tab === tab && engine.page.tab === tab ? engine.prepareMac(input, pointing, signal) : undefined,
					async deliver(words, pointing, current, question, recording, preview) {
						if (!current()) return false;
						await use(ws, s);
						if (!current() || s.tab !== tab || engine.page.tab !== tab) return false;
						if (question !== undefined && engine.speech.open?.id !== question) return false;
						selected = pointing;
						engine.typed(words, undefined, pointing, edit, recording, preview);
						return true;
					},
				});
			}
		}
		const match = destination(view, tabs);
		if (match === "absent") {
			const url = address(view?.front?.window?.url);
			// A tab can still be joining an already enabled site.
			if (url && (websites.loading!(view) || [...siteClients].some(c => c.data.site === new URL(url).origin))) return "uncertain";
		}
		return match;
	},
};
// One conversation, whatever happens to the connection or the server. RIFF_BRAIN=0 goes back to a planner per request.
const brain = process.env.RIFF_BRAIN === "0" ? undefined : new Brain(), worker = brain && new Worker();
if (brain) brain.tabs = openTabs;
// Riff Live's jobs are its own, in a T3 thread of their own.
const liveJobs = liveWorker();
/** Riff.app and Riff Live never listen at once: the one he starts last has it. */
function liveChanged() {
	mac?.session.hold(live?.session.on ? "Riff Live started, so I stopped listening." : undefined);
	listeningChanged();
	if (live?.session.on) pagesToo();
}
function openMac(ws: ServerWebSocket<Client>) {
	const session = new MacSession(data => { ws.send(data); }, undefined, undefined, websites, brain, worker, tabs);
	session.started = () => live?.session.end("You started Riff.");
	return session;
}
const pagesToo = () => { if (brain) void readPages().catch(() => {}); };
const connected = () => mac || live || [...engines.values()].some(s => s.clients.size);

function session(name: string, site?: Site) {
	let s = engines.get(name);
	if (!s) {
		const clients = new Set<ServerWebSocket<Client>>();
		// Only one place talks: the one whose microphone was on last.
		// It's the one with the microphone on, as only that one can cancel the echo. Otherwise it's where they last typed or chose.
		const mouth = () => { const on = (c: ServerWebSocket<Client>) => +(Date.now() - (c.data.heard ?? 0) < 2000); return [...clients].sort((a, b) => on(b) - on(a) || (b.data.turn ?? 0) - (a.data.turn ?? 0))[0]; };
		s = { clients, engine: Engine.create(site ? home(ROOT, site) : projectDir(ROOT, name), m => {
			if (site) live?.session.pageEvent(name, m);
			if (site && live?.session.on && /^(speak|hold|go|quiet)$/.test((m as any).type)) return;
			if (site && mac?.session.listening) {
				const active = engines.get(name);
				// Agent questions are not website design choices.
				if ((m as any).type !== "ask" || !(m as any).id || active?.ready?.speech.open?.layer !== undefined)
					mac.session.pageEvent(name, active?.tab, m, active?.ready?.speech.open?.layer);
				if (/^(speak|hold|go|quiet)$/.test((m as any).type)) return;
			}
			const data = JSON.stringify(m);
			if ((m as any).type === "speak") return void mouth()?.send(data);
			for (const c of clients) {
				if (!c.data.site) c.send(data);
				else if (!c.data.ear) {
					const mine = forTab(m, c.data.tab, engines.get(name)?.tab);
					if (mine) c.send(mine === m ? data : JSON.stringify(mine));
				} else if (/^(hold|go|quiet)$/.test((m as any).type)) c.send(data);
			}
		},
			data => { if (!site || !appListens()) mouth()?.send(data); }, site && new SitePage(site, ROOT)) };
		s.engine.catch(() => engines.delete(name));
		engines.set(name, s);
	}
	return s;
}

/** Join a real site's session once we know which folder it comes from, and ask when we can't tell. */
async function joinSite(ws: ServerWebSocket<Client>, path?: string) {
	const origin = ws.data.site!;
	let site: Site | undefined, why: string | undefined;
	if (ws.data.ear) {
		const page = () => [...engines].flatMap(([name, s]) => [...s.clients].filter(c => !c.data.ear && c.data.site === origin).map(c => ({ name, s, used: c.data.used ?? 0 }))).sort((a, b) => b.used - a.used)[0];
		for (let i = 0; i < 300 && !page() && ws.readyState === 1; i++) await Bun.sleep(200);
		const p = page();
		if (!p || ws.readyState !== 1) return;
		ws.data.project = p.name; p.s.clients.add(ws); clearTimeout(p.s.resting);
		return (await p.s.engine).hello();
	}
	try {
		site = path ? await remember(ROOT, path, origin) : undefined;
		if (!path) {
			if (process.env.RIFF_PAGES_URL && origin === new URL(process.env.RIFF_PAGES_URL).origin) { await seen(ws); site = await sharedPage(ROOT, String(ws.data.outline?.url ?? "")); }
			site ??= await resolveSite(ROOT, origin, !!ws.data.near);
			if (!site && await seen(ws)) {
				const found = await search(ws.data.outline.text), best = found.filter(f => f.hits >= found[0].hits * .8).slice(0, 5);
				// Another computer's localhost may be running its own copy, so that's never assumed.
				if (best.length === 1 && (ws.data.near || !loopback(origin))) site = await remember(ROOT, best[0].root, origin);
				else if (best.length) {
					ws.data.offered = best.map(f => f.root);
					return offerFolder(ws);
				}
				why = "I couldn’t find it myself. Type its path on Riff’s machine";
			}
		}
	} catch (e) { why = `Couldn’t use that folder. ${(e as NodeJS.ErrnoException).code === "ENOENT" ? "It isn’t on Riff’s machine." : (e as Error).message}`; }
	if (!site) return void ws.send(JSON.stringify({ type: "folder", why }));
	if (ws.readyState !== 1) return; // closed while we looked
	ws.data.project = `site ${site.id}`; // no page of Riff's can have a space in its name, so these never collide
	const s = session(ws.data.project, site);
	s.clients.add(ws);
	clearTimeout(s.resting);
	const e = s.ready = await s.engine;
	e.page.wake?.();
	if (!s.tab || ![...s.clients].some(c => c !== ws && c.data.tab === s.tab)) await use(ws, s);
	if (ws.data.outline && ws.data.tab === s.tab) e.page.receive?.(ws.data.outline);
	e.hello();
}
/** Wait for the page to say what's on it. */
async function seen(ws: ServerWebSocket<Client>) { for (let i = 0; i < 100 && !ws.data.outline && ws.readyState === 1; i++) await Bun.sleep(100); return !!ws.data.outline; }
const extension = buildExtension();
const installLine = (host: string | null) => `mkdir -p ~/riff-extension && curl -fsS ${/^(localhost|127)/.test(host ?? "") ? "http" : "https"}://${host}/extension.tar | tar x -C ~/riff-extension`;

// iife: the bridge shares a window with the page's own scripts, so nothing of it may become a global.
async function bundle() {
	const built = await Bun.build({ entrypoints: [root + "/client/studio.ts", root + "/client/bridge.ts"], target: "browser", format: "iife", minify: process.env.NODE_ENV === "production" });
	if (!built.success) throw new AggregateError(built.logs, "client build failed");
	return Object.fromEntries(await Promise.all(built.outputs.map(async o => [o.path.split("/").at(-1)!, await o.text()])));
}
let js = await bundle();
const dev = process.env.NODE_ENV !== "production";
const page = (body: BodyInit, type = "text/html", csp = "frame-ancestors 'none'") => new Response(body, { headers: { "content-type": type + "; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": csp } });
// The previewed page is model-written. Wherever it's opened, it gets an opaque origin and no network beyond Google Fonts.
const PREVIEW = "sandbox allow-scripts; frame-ancestors 'self'; default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; img-src 'self' data: blob:; media-src 'self' data: blob:";

const allowed = (req: Request) => {
	const user = req.headers.get("tailscale-user-login");
	return user ? USERS.includes(user) : /^(localhost|127\.0\.0\.1)(:|$)/.test(req.headers.get("host") ?? "") && !req.headers.has("x-forwarded-for");
};

/** A file he dropped or pasted on a page. Answers with the address the page can show it at. */
async function addMedia(req: Request, url: URL) {
	const from = req.headers.get("origin") ?? "", host = req.headers.get("x-forwarded-host") ?? req.headers.get("host"), site = url.searchParams.get("site"), tab = url.searchParams.get("tab");
	if (site ? from !== `chrome-extension://${ID}` : from !== `https://${host}` && from !== `http://${host}`) return new Response("Bad origin", { status: 403 });
	const headers = { "access-control-allow-origin": from, "access-control-allow-headers": "content-type" };
	if (req.method !== "POST") return new Response(null, { headers });
	const s = site ? [...engines.values()].find(s => [...s.clients].some(c => c.data.site === site && c.data.tab === tab)) : session(projectDir("", url.searchParams.get("p") ?? "untitled"));
	try {
		if (!s) throw new Error("Riff doesn't know this site's folder yet.");
		const m = await forWeb(await req.bytes(), url.searchParams.get("name") ?? "", req.signal);
		return Response.json({ url: await (await s.engine).page.media(m) }, { headers });
	} catch (e) { return new Response((e as Error).message.slice(0, 200), { status: 422, headers }); }
}

const server = Bun.serve<Client>({
	maxRequestBodySize: 1 << 30, // a clip straight from a phone
	port: PORT, hostname: "127.0.0.1",
	async fetch(req, server) {
		if (!allowed(req)) return new Response("Riff is private to its owner.", { status: 403 });
		const url = new URL(req.url), name = url.searchParams.get("p") ?? "untitled";
		if (url.pathname === "/agent" || url.pathname === "/mac-agent" || url.pathname === "/media" || url.pathname === "/ws" || url.pathname === "/mac" || url.pathname === "/live" || url.pathname === "/tabs") {
			if (!await owner(req, server.requestIP(req)?.port, server.port!, USERS[0] ?? "")) return new Response("Owner only", { status: 403 });
			if (url.pathname === "/mac" || url.pathname === "/live") {
				if (req.headers.has("origin") || (req.headers.get("tailscale-user-login") ?? undefined) !== USERS[0]) return new Response("Native owner only", { status: 403 });
				return server.upgrade(req, { data: { project: "", [url.pathname === "/mac" ? "mac" : "live"]: true } }) ? undefined : new Response("Expected a WebSocket", { status: 400 });
			}
			if (url.pathname === "/tabs") { // what each open tab can do, from the extension alone
				if (req.headers.get("origin") !== `chrome-extension://${ID}`) return new Response("Bad origin", { status: 403 });
				return server.upgrade(req, { data: { project: "", tabs: true } }) ? undefined : new Response("Expected a WebSocket", { status: 400 });
			}
			if (url.pathname === "/agent") {
				server.timeout(req, 150);
				return agentRequest(req, engines);
			}
			if (url.pathname === "/media") { server.timeout(req, 180); return addMedia(req, url); }
			if (url.pathname === "/mac-agent") { server.timeout(req, 250); return macRequest(req, mac?.session.helper); }
		}
		// Another account on this machine doesn't get his projects either.
		if (/^\/(?:projects$|sites$|export$|preview\/)/.test(url.pathname) && !await peer(req.headers.has("tailscale-user-login"), server.requestIP(req)?.port, server.port!)) return new Response("Owner only", { status: 403 });
		if (url.pathname === "/chat" || url.pathname === "/chat.json") {
			if (!await owner(req, server.requestIP(req)?.port, server.port!, USERS[0] ?? "")) return new Response("Owner only", { status: 403 });
			if (url.pathname === "/chat") return page(Bun.file(root + "/client/chat.html"), "text/html", "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");
			return page(JSON.stringify(brain ? history(brain).slice(-300) : []), "application/json");
		}
		if (url.pathname === "/chat.js") return page(Bun.file(root + "/client/chat.js"), "text/javascript");
		if (url.pathname === "/ws") {
			// The previewed page runs in an opaque origin, and other sites must not be able to drive this socket either.
			const origin = req.headers.get("origin");
			const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
			const site = url.searchParams.get("site");
			if (site) { // Only Riff's own extension, whose ID is fixed by its key, may open a real site.
				if (origin !== `chrome-extension://${ID}` || !/^https?:\/\/[^/]+$/.test(site)) return new Response("Bad origin", { status: 403 });
				return server.upgrade(req, { data: { project: "", site, near: !req.headers.has("tailscale-user-login"), ear: url.searchParams.has("ear"), tab: url.searchParams.get("tab")?.slice(0, 20) } }) ? undefined : new Response("Expected a WebSocket", { status: 400 });
			}
			if (origin !== `https://${host}` && origin !== `http://${host}`) return new Response("Bad origin", { status: 403 });
			return server.upgrade(req, { data: { project: projectDir("", name) } }) ? undefined : new Response("Expected a WebSocket", { status: 400 });
		}
		if (dev && url.pathname === "/") js = await bundle();
		if (url.pathname === "/") return page(Bun.file(root + "/client/index.html"));
		// Under its project's name, so the page's own media/ addresses work here as they do in its folder.
		const [, preview, folder, file] = /^\/(preview)\/([\w-]+)\/(?:media\/([\w-]+\.\w+))?$/.exec(url.pathname) ?? [];
		if (preview) return file ? new Response(Bun.file(join(projectDir(ROOT, folder), "media", file)), { headers: { "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'" } }) : page(Bun.file(root + "/client/preview.html"), "text/html", PREVIEW);
		if (url.pathname === "/studio.css") return page(Bun.file(root + "/client/studio.css"), "text/css");
		if (url.pathname === "/mic.js") return page(Bun.file(root + "/client/mic.js"), "text/javascript");
		if (js[url.pathname.slice(1)]) return page(js[url.pathname.slice(1)], "text/javascript");
		if (url.pathname === "/projects") return Response.json((await readdir(ROOT, { withFileTypes: true }).catch(() => [])).filter(d => d.isDirectory()).map(d => d.name));
		if (url.pathname === "/sites") return Response.json(await running());
		if (url.pathname === "/extension") return new Response(`Install or update Riff's Chrome extension.\n\n1. In Terminal on your computer:\n\n   ${installLine(req.headers.get("x-forwarded-host") ?? req.headers.get("host"))}\n\n2. First time only: open chrome://extensions, turn on Developer mode, click "Load unpacked" and choose the riff-extension folder in your home folder.\n3. Press Option+R (Alt+R) or click Riff in the toolbar. The first time, allow the site and expect one reload. After that, switch Edit and Browse without reloading. Use “Turn off site” to disconnect the editor.\n\nAfter an update, reload the site. The extension picks up the new files itself.\n`);
		if (url.pathname === "/extension.tar") return new Response(await new Bun.Archive((await extension).files).bytes(), { headers: { "content-type": "application/x-tar" } });
		if (url.pathname === "/export") return new Response(await withMedia(toHtml((await session(projectDir("", name)).engine).current(), true), projectDir(ROOT, name)), { headers: { "content-type": "text/html; charset=utf-8", "content-disposition": `attachment; filename="${projectDir("", name)}.html"`, "content-security-policy": "sandbox" } });
		return new Response("Not found", { status: 404 });
	},
	websocket: {
		maxPayloadLength: 1 << 22,
		async open(ws) {
			if (ws.data.tabs) { ws.data.page = tabs.connect(m => { ws.send(JSON.stringify(m)); }, () => ws.close(4000, "Another Chrome took over.")); return; }
			warm(); warmPlaces();
			wake().catch(e => console.warn("voice:", e.message)); // the browser's own voice stands in
			if (ws.data.mac) {
				const old = mac;
				mac = { socket: ws, session: openMac(ws) };
				old?.session.close();
				if (live?.session.on) liveChanged();
				if (old) listeningChanged();
				old?.socket.close(1000, "Replaced");
				ws.data.deaf = listening(); // ready before he first says something
				void warmShortcuts(); void warmSpeaker().catch(() => {}); warmHands(); pagesToo();
				return;
			}
			if (ws.data.live) {
				const old = live;
				old?.session.close();
				live = { socket: ws, session: new LiveSession(data => { ws.send(data); }, websites, liveJobs, { changed: liveChanged, taken: () => !!mac?.session.listening, ping: () => { ws.ping(); } }) };
				old?.socket.close(4001, "Another Mac connected");
				pagesToo();
				return;
			}
			if (ws.data.site) {
				ws.send(JSON.stringify({ type: "hello", extension: (await extension).build, update: "open /extension on Riff" }));
				if (!ws.data.ear && ws.readyState === 1) { siteClients.add(ws); siteMoved.set(ws.data.site, Date.now()); macState(ws); }
				await (ws.data.joined = joinSite(ws));
			} else {
				const s = session(ws.data.project);
				s.clients.add(ws);
				ws.send(JSON.stringify({ type: "hello", project: ws.data.project }));
				(await s.engine).hello();
			}
			audioCheck ??= hears();
			const check = await audioCheck;
			if (!check.ok) audioCheck = undefined;
			if (!check.unsure || /signed in|login/.test(check.detail)) ws.send(JSON.stringify({ type: "audio", ...check }));
		},
		async message(ws, data) {
			if (ws.data.tabs) { if (typeof data === "string") ws.data.page?.receive(JSON.parse(data)); return; }
			if (ws.data.mac) {
				if (mac?.socket === ws) {
					const before = mac.session.listening;
					mac.session.receive(data);
					if (mac.session.listening !== before) { listeningChanged(); if (mac.session.listening) pagesToo(); }
				}
				return;
			}
			if (ws.data.live) { if (live?.socket === ws) live.session.receive(data); return; }
			// Drop before awaiting join too: never replay buffered speech when Mac stops.
			if (typeof data !== "string" && live?.session.on) return;
			if (ws.data.site && mac?.session.listening && typeof data !== "string") return;
			if (ws.data.site && !engines.has(ws.data.project)) { // still finding its folder
				const m = typeof data === "string" ? JSON.parse(data) : {};
				if (m.type === "folder") return void await joinSite(ws, String(m.path).slice(0, 1000));
				if (m.type === "pick" && ws.data.offered) {
					if (!mac?.session.listening) chooseFolder(ws, +m.n - 1);
					return;
				}
				if (m.type === "page" && m.m?.type === "outline") ws.data.outline = m.m; // what's on the page, for when we do know
				await ws.data.joined;
				if (!engines.has(ws.data.project)) return;
			}
			const s = session(ws.data.project), e = await s.engine;
			if (typeof data !== "string") {
				if (!data.byteLength || data.byteLength % 2 !== 0 || data.byteLength > 32000) return;
				if (live?.session.on || (ws.data.site && mac?.session.listening)) return;
				if (Date.now() - (ws.data.heard ?? 0) > 2000) ws.data.turn = Date.now();
				ws.data.heard = Date.now();
				e.audio(new Int16Array(new Uint8Array(data).buffer));
				return;
			}
			const m = JSON.parse(data);
			if (m.type === "typed" || m.type === "pick") ws.data.turn = Date.now();
			if (ws.data.site && !ws.data.ear) {
				// A page may be visible before 'here' and while a different tab
				// still owns the engine. Keep that page's own handle, never an AX id.
				if (m.type === "pointer") {
					const url = address(ws.data.outline?.url);
					if (url) {
						if (ws.data.hover?.url !== url) ws.data.hover = new Hovers(url);
						if (m.clear) ws.data.pin = undefined;
						else if (m.out) ws.data.hover.add("", "");
						else if (/^[\w-]{1,80}$/.test(String(m.id))) {
							const what = String(m.what ?? "").slice(0, 700);
							if (m.pinned) ws.data.pin = `PINNED @${m.id} ${what}`;
							else ws.data.hover.add(String(m.id), what);
						}
					}
				}
				if (m.type === "page") {
					if (m.m?.type === "outline") {
						if (address(ws.data.outline?.url) !== address(m.m.url)) ws.data.hover = ws.data.pin = undefined;
						ws.data.outline = m.m;
					}
					if (m.m?.type === "here") return void await use(ws, s);
					// An answer comes from the tab that was asked, which may no longer be the one in use.
					if (ws.data.tab !== s.tab && m.m?.type !== "reply" && m.m?.type !== "landed" && m.m?.type !== "missed") return;
				} else if (m.type === "typed") await use(ws, s);
				else if (/^(pointer|gesture)$/.test(m.type) && ws.data.tab !== s.tab) return; // left over from the tab they were in
			}
			if (m.type === "edit") { ws.data.drags ??= new Set(); if (m.done || m.cancel) ws.data.drags.delete(String(m.key)); else ws.data.drags.add(String(m.key)); }
			if (m.type === "pointer" && !m.out) e.pointer({ id: String(m.id), what: String(m.what ?? ""), pinned: !!m.pinned, clear: !!m.clear });
			else if (m.type === "typed" && String(m.text).trim()) e.typed(String(m.text).slice(0, 8000));
			else if (m.type === "edit") { const active = e.page.tab; if (ws.data.tab) e.page.tab = ws.data.tab; e.edit(String(m.key), String(m.text ?? "").slice(0, 200_000), !!m.done, String(m.label ?? ""), { from: String(m.from ?? ""), n: Number(m.n) || 0, join: !!m.join, cancel: !!m.cancel }); e.page.tab = active; } // a late one still belongs to its own tab
			else if (m.type === "gesture") e.gesture({ id: String(m.id), what: String(m.what ?? ""), from: Math.max(0, Number(m.from) || 0), to: Math.max(0, Number(m.to) || 0), live: !!m.live });
			else if (m.type === "agentSelect") e.agents.select(String(m.id), String(m.answer ?? ""));
			else if (m.type === "undo") m.to === undefined ? e.undo() : e.backTo(m.to);
			else if (m.type === "redo") e.redo();
			else if (m.type === "stop") e.stop();
			else if (m.type === "voice") e.speech.setMode(String(m.mode));
			else if (m.type === "pick") e.pick(+m.id, +m.n);
			else if (m.type === "try") e.try(+m.id, +m.n);
			else if (m.type === "dismiss") e.dismiss(+m.id);
			else if (m.type === "sounded") e.speech.sounded(+m.id, +m.latency);
			else if (m.type === "allow" && !(ws.data.site && appListens())) e.page.allow?.(+m.n);
			else if (m.type === "page") e.page.receive?.(m.m ?? {});
			else if (m.type === "hush") { ws.data.heard = undefined; e.hush(); }
			else if (m.type === "previous") ws.send(JSON.stringify({ type: "previous", ...(m.original ? e.original() : e.previous()) }));
		},
		pong(ws) { if (live?.socket === ws) live.session.alive(); },
		close(ws) {
			if (ws.data.tabs) return ws.data.page?.gone();
			if (ws.data.site) siteMoved.set(ws.data.site, Date.now());
			if (siteClients.delete(ws) && ws.data.offered) mac?.session.folderChanged();
			ws.data.deaf?.();
			if (mac?.socket === ws) { mac.session.close(); mac = undefined; listeningChanged(); }
			if (live?.socket === ws) { live.session.close(); live = undefined; }
			const s = ws.data.mac || ws.data.live ? undefined : engines.get(ws.data.project);
			s?.clients.delete(ws);
			void s?.engine.then(e => {
				for (const key of ws.data.drags ?? []) e.edit(key, "", true); // the page went away mid-drag: keep what it showed
				if (s.clients.size) return;
				e.hush(); e.agents.disconnect();
				if (e.page.rest) { clearTimeout(s.resting); s.resting = setTimeout(() => { if (!s.clients.size) e.page.rest!(); }, 300_000); }
			});
			if (!connected()) { cool(); rest(); }
		},
	},
});
setInterval(() => { if (connected()) { warm(); warmPlaces(); } }, 60_000);
console.log(`Riff on http://127.0.0.1:${server.port}, projects in ${ROOT}`);
// Playwright takes over these signals, which would otherwise leave the old server holding the port.
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => process.exit(0));
