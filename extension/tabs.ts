// Tells Riff what can be done in each open tab, while it listens. list.ts reads the pages.
// A sleeping tab is never woken: Riff gets its title and address only.
const ALL = { origins: ["http://*/*", "https://*/*"] };
let ws: WebSocket | undefined, on = false, ping: ReturnType<typeof setInterval> | undefined, again: ReturnType<typeof setTimeout> | undefined;
/** The server's number for this session. It goes back with everything, so nothing from an earlier one counts. */
let run = 0;
/** The tab he's looking at, if it's a web page and Chrome is in front. */ let front: number | undefined, looks = 0;
/** Tabs the server knows of, the document each one's controls came from, and tabs on their way to another page, whose old page may still talk. */
const known = new Set<number>(), docs = new Map<number, string>(), loading = new Set<number>();
const say = (m: object) => { if (ws?.readyState === 1) ws.send(JSON.stringify({ ...m, run })); };
type Tab = chrome.tabs.Tab & { frozen?: boolean };
const web = (t: Tab) => t.id !== undefined && !t.incognito && /^https?:/.test(t.url ?? ""), asleep = (t: Tab) => !!t.discarded || !!t.frozen || t.status === "unloaded";
const about = (t: Tab) => { const u = new URL(t.url!); known.add(t.id!); return { type: "tab", tab: t.id, title: t.title ?? "", url: u.origin + u.pathname, front: t.id === front }; };
const quiet = (id: number) => void chrome.tabs.sendMessage(id, { riff: "off" }).catch(() => {});
/** Its title and address, and none of the controls from before. */
const clear = (t: Tab) => { docs.delete(t.id!); say({ ...about(t), all: true, ...(asleep(t) && { asleep: true }) }); };
const forget = (id: number) => {
	if (front === id) front = undefined;
	docs.delete(id); loading.delete(id);
	if (known.delete(id)) say({ type: "tab", tab: id, gone: true });
};

async function read(t: Tab, fresh = true) {
	if (!on || t.id === undefined) return;
	if (!web(t)) return forget(t.id);
	const id = t.id, mine = run;
	// Focus and the initial tab sweep may race a navigation. Only Chrome's completion
	// event can release this guard, never a focus change or an older tab snapshot.
	if (loading.has(id)) return;
	if (t.status === "loading") { clear(t); return; }
	if (fresh || asleep(t)) clear(t);
	if (asleep(t)) return;
	const ok = await chrome.scripting.executeScript({ target: { tabId: id }, files: ["list.js"], injectImmediately: true }).then(() => true, () => false);
	if (!on) return quiet(id); // it ended while the script was on its way
	if (!ok && run === mine && known.has(id) && !loading.has(id)) clear(t); // a site he hasn't allowed, or one of Chrome's own
}
async function inFront(reading = true) {
	const mine = ++looks, w = await chrome.windows.getLastFocused({ populate: true }).catch(() => undefined);
	if (!on || mine !== looks) return;
	const t = w?.focused ? w.tabs?.find(t => t.active) : undefined, now = t && web(t) ? t : undefined;
	if (now?.id === front) return;
	front = now?.id; say({ type: "front", tab: front });
	if (now && reading) void read(now, false);
}
async function start() {
	const mine = run; await inFront(false); if (run !== mine || !on) return;
	const tabs = (await chrome.tabs.query({}) as Tab[]).filter(web); if (run !== mine || !on) return;
	tabs.sort((a, b) => +(b.id === front) - +(a.id === front) || +b.active - +a.active || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
	for (const t of tabs) { if (run !== mine || !on) return; await Promise.race([read(t), new Promise(r => setTimeout(r, 500))]); }
}
/** Pages stop reading, and whatever Riff was doing in one stops too. */
async function stop() {
	on = false; run = 0; front = undefined; looks++; known.clear(); docs.clear(); loading.clear();
	const tabs = await chrome.tabs.query({}) as Tab[]; if (on) return; // he started again, and those pages are wanted
	for (const t of tabs) if (web(t) && !asleep(t)) quiet(t.id!);
}

const aside = async () => (await chrome.storage.session.get("aside")).aside === true;
/** One quiet connection, so that Riff can ask when he starts talking to it. */
export async function connect(server: () => Promise<string>) {
	void chrome.alarms.get("riff").then(a => { if (!a) void chrome.alarms.create("riff", { periodInMinutes: 1 }); });
	if (ws && ws.readyState < 2 || await aside()) return;
	const at = await server(); if (ws && ws.readyState < 2) return;
	const mine = ws = new WebSocket(at.replace(/^http/, "ws") + "/tabs");
	mine.onopen = () => { if (ws !== mine) return; clearInterval(ping); ping = setInterval(() => say({ type: "ping" }), 20_000); }; // Chrome ends a quiet worker, and the connection with it, after 30 seconds
	mine.onmessage = ({ data }) => {
		if (ws !== mine) return;
		const m = JSON.parse(data);
		if (m.type === "tabs") { if (on) void stop(); if (m.on === true) { on = true; run = m.run; void start(); } return; }
		if (m.run !== run || !on) return;
		const doc = docs.get(m.tab), to = { documentId: doc };
		if (m.type === "cancel") { if (doc) void chrome.tabs.sendMessage(m.tab, { riff: "cancel", id: m.id }, to).catch(() => {}); return; }
		if (!/^(?:press|peek|set)$/.test(m.type)) return;
		if (!doc) return say({ type: "did", id: m.id, error: "That page has changed. Look again." });
		void chrome.tabs.sendMessage(m.tab, { riff: m.type, id: m.id, on: String(m.on).split("-")[1], name: m.name, value: m.value, change: m.change }, to).then(r => say({ type: "did", id: m.id, ...(r ?? {}) }), () => say({ type: "did", id: m.id })); // the page went away, maybe because of the press
	};
	mine.onclose = ({ code }) => {
		if (ws !== mine) return; clearInterval(ping); if (on) void stop();
		// Another Chrome profile took over. This one takes it back when he's next in one of its windows.
		if (code === 4000) return void chrome.storage.session.set({ aside: true });
		clearTimeout(again); again = setTimeout(() => void connect(server), 5000);
	};
}
/** What a page sent. */
export async function fromPage(m: any, from: chrome.runtime.MessageSender): Promise<object> {
	const { tab, documentId: doc } = from, id = tab?.id; if (id === undefined || !doc || from.frameId !== 0) return {};
	if (!on) { quiet(id); return {}; }
	if (!web(tab!) || loading.has(id)) return {};
	const full = (i: any) => ({ ...i, id: `w${id}-${i.id}`, ...(i.by && { by: `w${id}-${i.by}` }) });
	if (m.t === "list") {
		if (m.all) docs.set(id, doc); else if (docs.get(id) !== doc) return {};
		say({ ...about(tab!), ...(m.all && { all: true }), ms: m.ms, items: m.items.map(full), ...(m.dropped && { dropped: m.dropped.map((i: string) => `w${id}-${i}`) }) }); return {};
	}
	if (m.t !== "inside" || docs.get(id) !== doc) return {};
	const mine = run, [r] = await chrome.scripting.executeScript({ target: { tabId: id, documentIds: [doc] }, world: "MAIN", func: inside, args: [String(m.q)] }).catch(() => []);
	return on && run === mine ? { found: r?.result ?? [] } : {};
}
export function listen(server: () => Promise<string>, refresh: () => Promise<void>) {
	void connect(server);
	chrome.alarms.onAlarm.addListener(() => { void refresh(); void connect(server); });
	chrome.tabs.onUpdated.addListener((id, info, tab) => {
		if (!on) return;
		if (!web(tab)) { forget(id); if (tab.active) void inFront(false); return; }
		// A new tab can become a web page without being activated again.
		if (tab.active && front !== id) void inFront(false);
		if (info.status === "complete") loading.delete(id);
		if (info.status === "loading") { loading.add(id); clear(tab); }
		else if (info.status === "complete" || info.url && tab.status === "complete" || "discarded" in info || "frozen" in info) void read(tab);
		else if (info.title) say(about(tab));
	});
	chrome.tabs.onRemoved.addListener(id => { if (on) forget(id); });
	chrome.tabs.onReplaced.addListener(async (now, was) => { if (!on) return; forget(was); const t = await chrome.tabs.get(now).catch(() => undefined); if (t) { void read(t); void inFront(false); } });
	chrome.tabs.onActivated.addListener(() => { if (on) void inFront(); });
	chrome.windows.onFocusChanged.addListener(async w => {
		if (on) void inFront();
		if (w !== chrome.windows.WINDOW_ID_NONE && await aside()) { await chrome.storage.session.remove("aside"); void connect(server); }
	});
}
export const allSites = () => chrome.permissions.request(ALL);
export const hasAll = () => chrome.permissions.contains(ALL);

/** Runs in the page's own world, where React and Vue leave what a closed dropdown would show. Only reads. Has to stand alone. */
function inside(q: string) {
	const KEYS = /^(?:items|options|actions|choices|menuItems|menu|overlay|entries|commands|data)$/, out: { i: number; items: string[] }[] = [];
	const words = (n: any, d = 0): string => d > 8 || n == null || typeof n === "boolean" ? "" : typeof n === "string" || typeof n === "number" ? String(n) : Array.isArray(n) ? n.map(x => words(x, d + 1)).join(" ") : n.props ? words(n.props.children, d + 1) : "";
	const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
	const label = (x: any) => typeof x === "string" ? x : x && typeof x === "object" ? tidy(["label", "title", "name", "text", "children"].map(k => typeof x[k] === "string" ? x[k] : x[k]?.props ? words(x[k]) : "").find(Boolean) ?? "") : "";
	const list = (v: any): string[] => { if (v && !Array.isArray(v) && Array.isArray(v.items)) v = v.items; if (!Array.isArray(v) || !v.length || v.length > 80) return []; const l = v.map(label).filter((s: string) => s && s.length < 80); return l.length >= v.length / 2 ? l : []; };
	const leaves = (n: any, own: string, got: string[], d = 0) => {
		if (!n || d > 14 || got.length > 60) return;
		if (Array.isArray(n)) { for (const x of n) leaves(x, own, got, d + 1); return; }
		const p = n.props; if (!p) return;
		const t = tidy(words(p.children)), acts = ["onSelect", "onClick", "onAction", "onPress", "href", "value"].some(k => k in p);
		if (acts && t && t.length < 80) { if (t !== own) got.push(t); return; }
		leaves(p.children, own, got, d + 1); for (const k of ["items", "options"]) got.push(...list(p[k]));
	};
	document.querySelectorAll(q).forEach((e: any, i) => {
		if (out.length > 150) return;
		try {
			const own = tidy(e.textContent ?? ""), key = Object.keys(e).find(k => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
			let found: string[] = [], hosts = 0;
			for (let f = key && e[key], d = 0; f && d < 30 && !found.length && hosts < 3; f = f.return, d++) {
				if (typeof f.type === "string") hosts++;
				const p = f.memoizedProps; if (!p || typeof p !== "object") continue;
				if (typeof f.type !== "string") for (const k in p) if (KEYS.test(k) && !found.length) found = list(p[k]);
				if (!found.length && f.type !== e.localName) { const got: string[] = []; leaves(p.children, own, got); if (hosts < 2 || got.length < 25) found = got; }
			}
			for (let v = e.__vueParentComponent, d = 0; v && d < 5 && !found.length; v = v.parent, d++) for (const k in v.props ?? {}) if (KEYS.test(k) && !found.length) found = list(v.props[k]);
			found = [...new Set(found)].filter(s => s !== own); if (found.length > 1) out.push({ i, items: found.slice(0, 60) });
		} catch { /* a page can put anything there */ }
	});
	return out;
}
