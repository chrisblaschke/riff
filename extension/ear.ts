// The offscreen document keeps a hands-free conversation across reloads. A hold,
// on the other hand, ends with the document that could have delivered its key-up.
import { Player } from "../client/speech.ts";

type Bar = chrome.runtime.Port;
type Session = { site: string; holding?: Bar; socket?: WebSocket; live: boolean; closeInput?: () => void; native?: Bar };
let current: Session | undefined;
const bars = new Map<Bar, string>();
function status(b: Bar) {
	const site = current?.live && current.site;
	const mine = !!site && bars.get(b) === site;
	b.postMessage({ live: mine, ...(site && !mine && { elsewhere: new URL(site).host }) });
}
const share = () => bars.forEach((_, b) => status(b));
function leave() {
	if (current && ![...bars.values()].includes(current.site)) stop();
}
chrome.runtime.onMessage.addListener(m => { if (m.t === "off" && m.site === current?.site) stop(); else if (m.t === "closed") setTimeout(leave, 500); });

const player = new Player((id, latency) => current?.socket?.readyState === 1 && current.socket.send(JSON.stringify({ type: "sounded", id, latency })));
function speak(s: Session, data: string | ArrayBuffer) {
	if (typeof data !== "string") {
		if (!s.native) return player.play(data);
		// Keep playback and echo gating together, on Riff's own audio device.
		const bytes = new Uint8Array(data);
		let binary = "";
		for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
		s.native.postMessage({ play: btoa(binary) });
		return;
	}
	const m = JSON.parse(data);
	if (s.native && (m.type === "hold" || m.type === "go")) return s.native.postMessage({ hold: m.type === "hold" });
	if (m.type === "hold") player.hold(); else if (m.type === "go") player.go(); else if (m.type === "quiet") { s.native?.postMessage({ quiet: true }); player.quiet(); } else if (m.type === "speak") player.speak(m.id, m.text);
}
function stop() {
	const s = current;
	current = undefined;
	s?.closeInput?.();
	player.quiet();
	if (s?.socket?.readyState === 1) s.socket.send(JSON.stringify({ type: "hush" }));
	s?.socket?.close();
	share();
}
async function start(server: string, site: string, asker: Bar, hold: boolean) {
	if (current?.site === site) return;
	if (current) stop();
	const s: Session = current = { site, holding: hold ? asker : undefined, live: false };
	function fail(why: string) {
		if (current !== s) return;
		stop();
		if (bars.has(asker)) asker.postMessage({ live: false, why });
	}
	const pending: ArrayBuffer[] = [];
	const url = `${server.replace(/^http/, "ws")}/ws?ear=1&site=${encodeURIComponent(site)}`;
	function connect() {
		const w = s.socket = new WebSocket(url);
		w.binaryType = "arraybuffer";
		w.onmessage = e => { if (current === s && s.socket === w) speak(s, e.data); };
		w.onopen = () => { if (current === s) for (const p of pending.splice(0)) w.send(p); };
		w.onclose = () => {
			if (current !== s || s.socket !== w) return;
			s.native?.postMessage({ quiet: true }); player.quiet();
			setTimeout(() => { if (current === s && s.socket === w) connect(); }, 1000);
		};
	}
	function heard(pcm: ArrayBuffer, level: number) {
		if (current !== s) return;
		if (!s.live) { s.live = true; share(); connect(); }
		bars.forEach((origin, b) => { if (origin === site) b.postMessage({ level }); });
		if (s.socket?.readyState === 1) { if (s.socket.bufferedAmount < 200_000) s.socket.send(pcm); }
		else if (pending.push(pcm) > 50) pending.shift();
	}
	try {
		const { os } = await chrome.runtime.sendMessage({ t: "platform" });
		if (!os) return fail("Couldn’t identify the microphone platform.");
		if (current !== s) return;
		if (os === "mac") {
			// Chrome exposes one mic flag for every tab. Never open it here, even
			// as a fallback: a real Chrome call must remain independently visible.
			const port = s.native = chrome.runtime.connect({ name: "page-microphone" });
			let beat: ReturnType<typeof setInterval> | undefined;
			const timeout = setTimeout(() => fail("Riff’s Mac microphone didn’t start."), 8000);
			s.closeInput = () => { clearInterval(beat); clearTimeout(timeout); port.disconnect(); };
			port.onDisconnect.addListener(() => { void chrome.runtime.lastError; fail("Check Riff.app and its microphone access."); });
			port.onMessage.addListener(m => {
				if (current !== s) return;
				if (m.why) return fail(m.why);
				if (m.ready && !beat) {
					port.postMessage({ start: true });
					beat = setInterval(() => port.postMessage({ alive: true }), 3000);
				} else if (m.pcm) { clearTimeout(timeout); heard(Uint8Array.from(atob(m.pcm), c => c.charCodeAt(0)).buffer, m.level); }
			});
			return;
		}
		player.unlock();
		const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
		const release = () => stream.getTracks().forEach(t => t.stop());
		if (current !== s) return release();
		s.closeInput = release;
		const ctx = new AudioContext({ sampleRate: 16000, latencyHint: "interactive" });
		s.closeInput = () => { release(); void ctx.close(); };
		await ctx.audioWorklet.addModule("mic.js");
		if (current !== s) return;
		const node = new AudioWorkletNode(ctx, "mic", { numberOfOutputs: 0 });
		node.port.onmessage = ({ data }) => heard(data.pcm, data.level);
		ctx.createMediaStreamSource(stream).connect(node);
		stream.getTracks()[0].onended = () => { if (current === s) stop(); };
	} catch (e) { fail((e as Error).name === "NotAllowedError" ? "ask" : "No microphone found."); }
}
chrome.runtime.onConnect.addListener(bar => {
	if (bar.name !== "ear" || bar.sender?.id !== chrome.runtime.id || bar.sender.url !== chrome.runtime.getURL("bar.html")) return;
	bars.set(bar, "");
	bar.onDisconnect.addListener(() => {
		bars.delete(bar);
		if (current?.holding === bar) stop();
		else setTimeout(leave, 15_000); // hands-free survives a reload
	});
	bar.onMessage.addListener(m => {
		if (m.site) bars.set(bar, m.site);
		if (m.latch) { if (current?.holding === bar) current.holding = undefined; return; }
		if (m.on === true && m.site) void start(m.server, m.site, bar, m.hold);
		else if (m.on === false && current?.site === m.site) stop(); else status(bar);
	});
});
