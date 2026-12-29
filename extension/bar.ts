// The studio's connection to the outside when it runs as the bar on a real site, in a frame that belongs to the extension.
declare const BUILD: string;
type Heard = { live?: boolean; /** The microphone is on, for another site. */ elsewhere?: string; level?: number; why?: string };
type Hooks = { joined: (port: MessagePort, edit: boolean) => void; mic: (h: Heard) => void };

export function embed(on: Hooks) {
	if (location.protocol !== "chrome-extension:") return;
	document.documentElement.classList.add("ext");
	const bar = document.getElementById("bar")!;
	bar.insertBefore(document.querySelector('[aria-label="What clicking does"]')!, document.getElementById("undo"));
	for (const id of ["phone", "agentsBtn", "voice", "historyBtn"]) bar.insertBefore(document.getElementById(id)!, document.getElementById("stop"));
	const off = document.createElement("button");
	off.className = "quiet"; off.textContent = "Turn off site"; off.title = "Disconnect Riff’s editor on this site in all tabs";
	off.onclick = () => void chrome.runtime.sendMessage({ t: "disableSite" });
	bar.append(off);
	let server = "", site = "", tab = 0, asked = "", talk = false, turning = Promise.resolve(), ear: chrome.runtime.Port | undefined, page: MessagePort | undefined;

	// The page could post messages to this frame too. Only our own content script knows the word the service worker is holding.
	const ready = new Promise<void>(ok => addEventListener("message", async function take(e) {
		if (!e.data?.riff || !e.ports[0]) return;
		const a = await chrome.runtime.sendMessage({ t: "check", word: e.data.riff });
		if (!a?.ok || page) return;
		removeEventListener("message", take);
		({ server, site, tab } = a);
		on.joined(page = e.ports[0], a.edit === true);
		new ResizeObserver(() => page!.postMessage({ type: "size", height: document.body.scrollHeight })).observe(document.body);
		if (a.ear) hear();
		ok();
	}));
	chrome.runtime.onMessage.addListener(m => { if (m.t === "allowed") { if (asked && m.token === asked) { asked = ""; void mic(true); } } else if (m.t === "listening" && page) hear(); }); // other tabs show it too

	function hear() {
		if (ear) return;
		ear = chrome.runtime.connect({ name: "ear" });
		ear.onMessage.addListener(h => { if (h.why === "ask") { asked = talk ? "" : crypto.randomUUID(); on.mic({ why: "Allow the microphone in the tab that opened." }); void chrome.runtime.sendMessage({ t: "allow", token: asked }); } else on.mic(h); });
		ear.onDisconnect.addListener(() => { ear = undefined; on.mic({ live: false }); });
		ear.postMessage({ site });
	}
	// In order, so letting go of Space before the microphone is ready still turns it off.
	const mic = (want: boolean, hold = false) => turning = turning.then(async () => {
		talk = hold; asked = ""; // holding Space ends when Chrome opens the permission tab
		if (want) await chrome.runtime.sendMessage({ t: "ear" });
		hear();
		ear!.postMessage({ on: want, hold, server, site });
	}).catch(() => {});
	return {
		ready, mic, build: BUILD,
		// A short tap becomes hands-free only once its key-up reaches this document.
		latch() { turning = turning.then(() => { ear?.postMessage({ latch: true }); }).catch(() => {}); },
		quiet() { turning = turning.then(() => { ear?.postMessage({ on: false, site }); }).catch(() => {}); },
		url: () => `${server.replace(/^http/, "ws")}/ws?tab=${tab}&site=${encodeURIComponent(site)}`,
		media: () => `${server}/media?tab=${tab}&site=${encodeURIComponent(site)}`,
		shot: async (): Promise<string> => (await chrome.runtime.sendMessage({ t: "shot" }).catch(() => undefined))?.image ?? "",
	};
}
