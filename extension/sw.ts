import { allSites, fromPage, hasAll, listen } from "./tabs.ts";

declare const BUILD: string;
/** Where Riff runs, set when the extension is built. */
declare const SERVER: string;
type Asked = { token?: string; t: string; word?: string };

const sites = async (): Promise<string[]> => (await chrome.storage.local.get("on")).on as string[] ?? [];
const server = async () => (await chrome.storage.local.get("server")).server as string ?? SERVER;
const originOf = (url?: string) => { try { const u = new URL(url!); return /^https?:$/.test(u.protocol) ? u.origin : undefined; } catch { return undefined; } };
/** Permissions are per host, so this asks for no other site. The scripts themselves are tied to the exact port. */
const host = (origin: string) => `${new URL(origin).protocol}//${new URL(origin).hostname}/*`;

async function register(on: string[]) {
	const have = await chrome.scripting.getRegisteredContentScripts();
	if (have.length) await chrome.scripting.unregisterContentScripts();
	for (const o of on) if (await chrome.permissions.contains({ origins: [host(o)] })) await chrome.scripting.registerContentScripts([
		{ id: `hook ${o}`, matches: [`${o}/*`], js: ["hook.js"], world: "MAIN", runAt: "document_start" },
		{ id: `page ${o}`, matches: [`${o}/*`], js: ["page.js"], runAt: "document_start" },
	]);
}
const badge = (tabId: number, on: boolean) => { void chrome.action.setBadgeText({ tabId, text: on ? "on" : "" }).catch(() => {}); void chrome.action.setBadgeBackgroundColor({ color: "#ff5a36" }); };
const first = (tab: number) => `edit ${tab}`;

/** Toggling the editor is local to this tab. Even a second tab opened before the site was
 * enabled can join without reloading: target the document we checked, never its successor. */
async function toggle(id: number, origin: string) {
	const send = () => chrome.tabs.sendMessage(id, { t: "toggleEditor", origin }, { frameId: 0 });
	if (await send().catch(() => false)) return;
	const [page] = await chrome.scripting.executeScript({ target: { tabId: id }, func: () => location.origin });
	if (page?.result !== origin || !page.documentId || !(await sites()).includes(origin)) return;
	const target = { tabId: id, documentIds: [page.documentId] };
	// Recheck after the document lookup: a content script may just have started.
	if (await send().catch(() => false)) return;
	await chrome.scripting.executeScript({ target, files: ["page.js"] });
	await chrome.tabs.sendMessage(id, { t: "toggleEditor", origin }, { documentId: page.documentId });
}

let oneSite = false; void chrome.storage.local.get("oneSite").then(async s => { oneSite = s.oneSite === true && !await hasAll(); });
listen(server, () => refresh());
chrome.action.onClicked.addListener(tab => {
	const origin = originOf(tab.url);
	if (!origin || tab.id === undefined) return;
	// Asked for first, while this still counts as a click. Already granted means no prompt. All sites at once, so that this is the only time and Riff
	// knows what each open page can do. It still changes only the sites he turns on. If he'd rather not, the next click asks for this site alone.
	void (oneSite ? chrome.permissions.request({ origins: [host(origin)] }) : allSites()).then(async ok => {
		if (!ok && !oneSite) { await chrome.storage.local.set({ oneSite: oneSite = true }); return; }
		if (!ok) return;
		const id = tab.id!, on = await sites();
		if (on.includes(origin)) return toggle(id, origin);
		await register([...on, origin]);
		await chrome.storage.local.set({ on: [...on, origin] });
		if (originOf((await chrome.tabs.get(id)).url) !== origin) return;
		await chrome.storage.session.set({ [first(id)]: origin });
		badge(id, true);
		await chrome.tabs.reload(id); // Only the first enable needs the hook before the site's code.
	});
});
chrome.tabs.onRemoved.addListener(id => {
	void chrome.storage.session.remove([first(id), `word ${id}`]);
	void chrome.runtime.sendMessage({ t: "closed" }).catch(() => {});
});
chrome.tabs.onUpdated.addListener(async (id, info, tab) => { if (info.status === "loading") badge(id, (await sites()).includes(originOf(tab.url) ?? "")); });

/** An unpacked extension keeps running its old files until it's reloaded. Do that when the ones on disk are newer. */
async function refresh() {
	const disk = await (await fetch(chrome.runtime.getURL("build.json"), { cache: "no-store" })).json().catch(() => undefined);
	if (disk?.build && disk.build !== BUILD) chrome.runtime.reload();
}
chrome.runtime.onInstalled.addListener(async () => register(await sites()));
chrome.runtime.onStartup.addListener(async () => register(await sites()));

// Offscreen documents can message the worker, but can't connect to native hosts.
// A content script or a page must never get access to this pipe.
chrome.runtime.onConnect.addListener(ear => {
	if (ear.name !== "page-microphone" || ear.sender?.id !== chrome.runtime.id || ear.sender.url !== chrome.runtime.getURL("ear.html") || ear.sender.tab) return;
	const host = chrome.runtime.connectNative("io.ax0s.riff.page");
	ear.onMessage.addListener(m => host.postMessage(m));
	host.onMessage.addListener(m => ear.postMessage(m));
	ear.onDisconnect.addListener(() => host.disconnect());
	host.onDisconnect.addListener(() => { void chrome.runtime.lastError; ear.disconnect(); });
});

chrome.runtime.onMessage.addListener((m: Asked, from, reply) => {
	if (from.id !== chrome.runtime.id) return;
	if (m.t === "list" || m.t === "inside") { void fromPage(m, from).then(reply, () => reply({})); return true; }
	const id = from.tab?.id, origin = originOf(from.tab?.url);
	(async () => {
		if (m.t === "platform") return chrome.runtime.getPlatformInfo();
		if (m.t === "word" && id !== undefined) { await chrome.storage.session.set({ [`word ${id}`]: m.word }); void refresh(); return {}; }
		if (m.t === "disableSite" && id !== undefined && origin && from.url === chrome.runtime.getURL("bar.html")) {
			const on = (await sites()).filter(o => o !== origin);
			await register(on);
			await chrome.storage.local.set({ on });
			void chrome.runtime.sendMessage({ t: "off", site: origin }).catch(() => {});
			for (const tab of await chrome.tabs.query({})) if (tab.id !== undefined && originOf(tab.url) === origin) badge(tab.id, false);
			return { ok: true };
		}
		if (m.t === "check" && id !== undefined) {
			const key = `word ${id}`, mine = (await chrome.storage.session.get(key))[key];
			if (!mine || mine !== m.word || !origin || !(await sites()).includes(origin)) return { ok: false };
			const edit = (await chrome.storage.session.get(first(id)))[first(id)] === origin;
			await chrome.storage.session.remove(first(id));
			return { ok: true, edit, server: await server(), site: origin, tab: id, ear: await chrome.offscreen.hasDocument() };
		}
		if (m.t === "ear") { if (!await chrome.offscreen.hasDocument()) await chrome.offscreen.createDocument({ url: "ear.html", reasons: [chrome.offscreen.Reason.USER_MEDIA], justification: "Hears you talk about the page, and keeps hearing you while it reloads." }); void chrome.runtime.sendMessage({ t: "listening" }).catch(() => {}); return {}; }
		if (m.t === "allow") { await chrome.storage.session.set({ back: id }); await chrome.tabs.create({ url: "allow.html#" + (m.token ?? "") }); return {}; }
		if (m.t === "allowed") { const back = (await chrome.storage.session.get("back")).back as number; if (back !== undefined) await chrome.tabs.update(back, { active: true }); if (id !== undefined) void chrome.tabs.remove(id); return {}; }
		if (m.t === "shot" && from.tab) return { image: await chrome.tabs.captureVisibleTab(from.tab.windowId, { format: "jpeg", quality: 70 }) };
		return {};
	})().then(reply, () => reply({}));
	return true;
});
