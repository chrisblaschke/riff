import { agentPanel } from "./agents.ts";
import { Player } from "./speech.ts";
import { embed } from "../extension/bar.ts";
import { BESIDE } from "./phone.ts";
type Msg = Record<string, any>;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const project = new URLSearchParams(location.search).get("p") ?? localStorage.getItem("riff-project") ?? "untitled";
const frame = $<HTMLIFrameElement>("page"), line = $("line"), sub = $("sub"), bar = $("bar"), input = $<HTMLInputElement>("input");
/** In the browser extension this is the bar on a real site (extension/bar.ts): no preview frame, and the microphone lives elsewhere. */
const site = embed({ joined: (p, edit) => { port = p; p.onmessage = e => fromPage(e.data); ready = true; setMode(edit ? "point" : "use"); if (doc) page(doc); }, mic: heard => { level = Math.max(heard.level ?? 0, level * .86); if (heard.live !== undefined) { elsewhere = heard.elsewhere ?? ""; micNow(heard.live); } if (heard.why) { want = false; trouble(heard.why); } } });
if (!site) localStorage.setItem("riff-project", project);
$("projectName").textContent = project;
document.title = `${project} · Riff`;

// ---- connection
let ws: WebSocket, retry = 500, doc: Msg | undefined, ready = false, pinName = "";
const send = (m: Msg) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); else if (m.type === "edit" && m.done) unsent.push(m); };
const unsent: Msg[] = []; // edits by hand made while offline
// Scripts in the page share its window with Riff's bridge, so window messages could be forged. The bridge gets a private
// port instead, handed over on load, before any page script exists.
let port: MessagePort | undefined;
let beside: MessagePort | undefined; // the phone view of a page Riff made
const page = (m: Msg) => { port?.postMessage(m); if (m.type === "doc" || m.type === "compare") beside?.postMessage(m); };
// Chrome doesn't transfer a page's Space press to the extension iframe.
// Its microphone and voice replies live outside this bar. Until a gesture
// reaches this document, show captions but don't queue audio for a later click.
const canPlay = () => !navigator.userActivation || navigator.userActivation.hasBeenActive;
function connect() {
	ws = new WebSocket(site ? site.url() : `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?p=${encodeURIComponent(project)}`);
	ws.binaryType = "arraybuffer";
	ws.onopen = () => { retry = 500; unsent.splice(0).forEach(send); send({ type: "voice", mode: voice.value }); if (problem === "offline") clear(); page({ type: "look" }); };
	ws.onclose = () => { if (macOn) { macOn = false; showMac(); } player.quiet(); trouble("Lost the connection. Reconnecting…", "offline"); setTimeout(connect, retry = Math.min(8000, retry * 2)); };
	ws.onmessage = ({ data }) => typeof data === "string" ? receive(JSON.parse(data)) : !macOn && canPlay() && player.play(data);
}

const player = new Player((id, latency) => send({ type: "sounded", id, latency })), voice = $<HTMLSelectElement>("voice");
voice.value = localStorage.getItem("riff-voice") ?? "needed";
voice.onchange = () => { localStorage.setItem("riff-voice", voice.value); if (canPlay()) player.unlock(); send({ type: "voice", mode: voice.value }); voice.blur(); };
let question: Msg | undefined;

// A Mac connection owns voice, not the user's choice to edit this tab by hand.
let macOn = false;
function showMac() {
	const editing = mode === "point";
	bar.classList.toggle("mac", macOn);
	bar.classList.toggle("editing", editing);
	page({ type: "away", on: macOn && !editing && !asking });
}
function setMode(next: string) {
	if (site && next !== "point") releaseHold();
	mode = next;
	pick("mode", mode);
	// A real site gets its normal shortcuts, clicks and scrolling back in Browse.
	page({ type: "mode", mode: site && mode === "use" ? "watch" : mode });
	if (site) showMac();
}

let state = "idle", problem = "", rest = 0, elsewhere = "";
const HELP = "Point, circle or drag while you talk.";
function say(main: string, small = "") { line.textContent = main; if (!problem) sub.textContent = small; }
function trouble(text: string, kind = "error") { problem = kind; sub.textContent = text; sub.className = "bad"; if (kind === "error") setTimeout(() => problem === kind && clear(), 7000); }
function clear() { problem = ""; sub.className = ""; sub.textContent = live ? HELP : "or press / to type"; }
function idle() { const answer = question?.options.length ? `Say it, click it, or press 1 to ${question.options.length}` : question && (live ? "Just answer" : "Hold Space to answer"); say(live ? (pinName ? `Talking about ${pinName}` : "Listening") : "Click to talk", answer || (live ? HELP : elsewhere ? `The microphone is on for ${elsewhere}` : "or press / to type"));
	// A question waits for an answer, so an older notice makes way for how to give one.
	if (answer && /^(old|deaf|usage)$/.test(problem)) { problem = ""; sub.className = ""; sub.textContent = answer; } }

const agents = agentPanel(send);
function receive(m: Msg) {
	if (m.type === "mac") {
		if (!site || macOn === !!m.connected) return;
		macOn = !!m.connected;
		if (macOn) { held = 0; want = false; site.quiet(); player.quiet(); if (!asking) typing(false); }
		return showMac();
	}
	if (macOn && /^(speak|hold|go|quiet)$/.test(m.type)) return;
	if (m.type === "agents") return agents(m);
	if (m.type === "agentTiming") return console.info("riff agents", m);
	if (site && fromSite(m)) return;
	if (m.type === "doc") {
		doc = m; if (ready) page(m);
		if (site) return;
		$("empty").hidden = !!m.body.trim() || !!m.css;
		if (m.writing && !m.body.trim() && m.css) say("Choosing type and color");
		tweaks(m);
	} else if (m.type === "state") {
		if ((state === "hearing") !== (m.state === "hearing")) page({ type: "hearing", on: m.state === "hearing" });
		page(m);
		state = m.state; bar.dataset.state = live ? state : state === "working" ? state : "off";
		$("stop").hidden = state !== "working";
		clearTimeout(rest);
		if (state === "hearing") say("Hearing you", problem ? "" : pinName ? `about ${pinName}` : "");
		else if (state === "working") { if (m.building) say("Building the page", "You can keep talking"); else if (m.deep) say("Looking closely at the page", "You can keep talking"); else if (line.textContent === "Hearing you") say("On it"); }
		else rest = window.setTimeout(idle, 3500);
		if (m.usage >= 80) trouble(`${m.usage}% of this week’s ChatGPT allowance is used`, "usage");
	} else if (m.type === "heard") {
		if (state !== "hearing") say(m.heard ? `“${m.heard}”` : m.say ?? "", m.heard ? m.changed ? "Done" : m.say ? "" : "No change" : "");
		if (m.changed) blip(660, .05);
	} else if (m.type === "phone") phone(m.on);
	else if (m.type === "aim" || m.type === "changes" || m.type === "say") page(m);
	else if (m.type === "ask") { question = m.id ? m : undefined; page(m); idle(); }
	else if (m.type === "quiet") player.quiet();
	else if (m.type === "hold") player.hold();
	else if (m.type === "go") player.go();
	else if (m.type === "speak" && canPlay()) player.speak(m.id, m.text);
	else if (m.type === "voice") { voice.value = m.mode; localStorage.setItem("riff-voice", m.mode); }
	else if (m.type === "undone") say(m.what ? `Undid “${m.what}”` : "Nothing to undo");
	else if (m.type === "history") showHistory(m);
	else if (m.type === "problem") trouble(m.text);
	else if (m.type === "saved" && m.ok === false) trouble(`Not saved: ${m.why}`);
	else if (m.type === "previous") { if (comparing) page({ type: "compare", doc: m }); }
	else if (m.type === "audio" && !m.ok) trouble(`Astra can’t hear on this ChatGPT account right now. Typing still works. (${m.detail.slice(0, 80)})`, "deaf");
	else if (m.type === "timing") console.info("riff timing", { ...m, heard: undefined });
}

function meet(frame: HTMLIFrameElement, run: (m: Msg) => void) { const c = new MessageChannel(); c.port1.onmessage = e => run(e.data); frame.contentWindow!.postMessage("riff-port", "*", [c.port2]); return c.port1; }
/** The page as a phone shows it, beside the page. A real site does this itself (client/phone.ts). */
function phone(on: boolean) {
	if (site) return page({ type: "phone", on });
	$("phone").setAttribute("aria-pressed", String(on));
	const box = $("beside"); box.hidden = !on; beside = undefined;
	if (!on) return box.replaceChildren();
	const small = document.createElement("iframe"); small.title = "Your page on a phone"; small.setAttribute("sandbox", "allow-scripts"); small.src = frame.src;
	small.onload = () => { beside = meet(small, m => { if (m.type === "pointer") send({ ...m, ...(m.what && { what: m.what + BESIDE }) }); else if (m.type === "key") key(m as any); }); beside.postMessage({ type: "mode", mode: "watch" }); if (doc) beside.postMessage(doc); };
	box.replaceChildren(small);
}
$("phone").onclick = () => phone($("phone").getAttribute("aria-pressed") !== "true");
frame.onload = () => {
	port?.close();
	port = meet(frame, fromPage);
	ready = true; page({ type: "mode", mode }); page({ type: "folded", folded: localStorage.getItem("riff-folded") === "1" }); if (doc) page(doc); if (question) page(question); if (ws?.readyState === 1) page({ type: "look" });
};
if (!site) frame.src = `/preview/${$("projectName").textContent!.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "untitled"}/`;
/** Messages about writing changes into a real site's code. */
let asking = false;
function fromSite(m: Msg): boolean {
	if (m.type === "query" && m.what === "shot") void site!.shot().then(image => send({ type: "page", m: { type: "reply", ask: m.ask, image } }));
	else if (m.type === "query") page(m);
	else if (m.type === "hello") { if (m.extension && m.extension !== site!.build) trouble(`Riff’s extension has an update. In Terminal: ${m.update}`, "old"); return true; }
	else if (m.type === "folder") { asking = true; say("Which folder is this site’s code in?", m.why ?? "Type its path on Riff’s machine"); typing(true); input.placeholder = m.guess ?? "~/code/my-site"; if (macOn) showMac(); }
	else if (m.type === "site") {
		page(m); $("allow").hidden = !m.held; $("allow").dataset.n = m.n;
		if (m.state === "saved") { if (m.files.length) sub.textContent = problem ? sub.textContent : `Saved in ${m.files.join(", ")}${m.shared ? `. Changes ${m.shared} everywhere${m.reach > 1 ? `, ${m.reach} here` : ""}` : m.reach > 1 ? `. Changes ${m.reach} places` : ""}`; }
		else if (m.state === "fixing") sub.textContent = "Adjusting the code to match";
	} else return false;
	return true;
}
function fromPage(m: Msg) {
	if (site && m.type === "toggleEditor") return setMode(mode === "point" ? "use" : "point");
	if (m.type === "pointer") { if (m.pinned) { pinName = m.name; if (state === "idle") idle(); } else if (m.clear) { pinName = ""; idle(); } send(m); }
	else if (m.type === "edit" || m.type === "gesture") send(m);
	else if (m.type === "file") void bring(m);
	else if (m.type === "spot") beside?.postMessage(m);
	else if (m.type === "phone") $("phone").setAttribute("aria-pressed", String(m.on));
	else if (m.type === "panel") localStorage.setItem("riff-folded", m.folded ? "1" : "");
	else if (m.type === "key") key(m as any);
	else if (m.type === "pick" || m.type === "try" || m.type === "dismiss") send(m);
	else if (site) send({ type: "page", m });
}

/** Send a dropped file over, then put it on the page like any other edit made by hand. */
async function bring({ file, ops, key }: Msg) {
	say("Adding your photo", file.name);
	try {
		const r = await fetch(`${site ? site.media() : `/media?p=${encodeURIComponent(project)}`}&name=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
		if (!r.ok) throw new Error(await r.text());
		const { url } = await r.json();
		send({ type: "edit", key, text: ops.replaceAll("MEDIA", url) + "\n", label: `Add ${file.name}`, done: true });
		idle();
	} catch (e) { idle(); trouble(`Couldn’t add ${file.name}. ${(e as Error).message}`); }
}

// ---- microphone
let live = false, want = false, ctx: AudioContext | undefined, stream: MediaStream | undefined, level = 0;
let starting = false;
async function mic(on: boolean, spoken = false) {
	const was = want;
	want = on;
	if (on === live && on === was) return;
	if (site) return site.mic(on, spoken);
	if (on === live) return;
	if (!on) {
		live = false; stream?.getTracks().forEach(t => t.stop()); void ctx?.close(); level = 0;
		send({ type: "hush" }); blip(330, .09);
	} else {
		if (starting) return;
		if (canPlay()) player.unlock();
		starting = true;
		try {
			stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
		} catch (e) { starting = want = false; return trouble((e as Error).name === "NotAllowedError" ? "The browser is blocking the microphone. Allow it in the address bar." : "No microphone found."); }
		ctx = new AudioContext({ sampleRate: 16000, latencyHint: "interactive" });
		await ctx.audioWorklet.addModule("/mic.js");
		starting = false;
		if (!want) { stream.getTracks().forEach(t => t.stop()); void ctx.close(); return; } // let go of Space before it was ready
		const node = new AudioWorkletNode(ctx, "mic", { numberOfOutputs: 0 });
		node.port.onmessage = ({ data }) => { level = Math.max(data.level, level * .86); if (state === "hearing") page({ type: "level", level }); if (ws.readyState === 1 && ws.bufferedAmount < 200_000) ws.send(data.pcm); };
		ctx.createMediaStreamSource(stream).connect(node);
		stream.getTracks()[0].onended = () => mic(false);
		live = true; blip(520, .09);
	}
	micNow(live);
}
function micNow(on: boolean) {
	if (site && on !== live) { live = want = on; blip(on ? 520 : 330, .09); }
	$("mic").setAttribute("aria-pressed", String(live));
	$("mic").setAttribute("aria-label", live ? "Turn microphone off" : "Turn microphone on");
	bar.dataset.state = live ? "idle" : "off";
	idle();
}
let tones: AudioContext | undefined;
function blip(hz: number, seconds: number) {
	if (!canPlay()) return;
	tones ??= new AudioContext();
	const o = tones.createOscillator(), g = tones.createGain(), t = tones.currentTime;
	o.frequency.setValueAtTime(hz, t); o.frequency.exponentialRampToValueAtTime(hz * 1.25, t + seconds);
	g.gain.setValueAtTime(.05, t); g.gain.exponentialRampToValueAtTime(.0001, t + seconds + .08);
	o.connect(g).connect(tones.destination); o.start(t); o.stop(t + seconds + .1);
}

// One line of ink: flat when off, your voice when talking, a travelling pulse while Astra works.
const canvas = $<HTMLCanvasElement>("wave"), g = canvas.getContext("2d")!;
const still = matchMedia("(prefers-reduced-motion:reduce)");
let amp = 0;
(function draw(t = 0) {
	const { width: w, height: h } = canvas;
	const talking = player.level; // the same line of ink, in the bar's own color, when it's Riff speaking
	amp += ((talking || (live ? Math.min(1, level * 9) : 0)) - amp) * .3; level *= .97;
	g.clearRect(0, 0, w, h);
	g.lineWidth = 4; g.lineCap = g.lineJoin = "round";
	g.strokeStyle = talking ? "#f4f1ea" : !live && state !== "working" ? "#a39e93" : "#ff5a36";
	g.beginPath();
	for (let x = 8; x <= w - 8; x += 3) {
		const u = x / w, edge = Math.sin(Math.PI * u) ** 1.5, clock = still.matches ? 0 : t;
		const voice = Math.sin(u * 23 + clock / 70) * .6 + Math.sin(u * 41 - clock / 47) * .4;
		const work = state === "working" ? Math.exp(-(((u - (clock / 1100 % 1.4) + .2) * 9) ** 2)) * Math.sin(u * 60) * .5 : 0;
		const y = h / 2 + (voice * (amp * .9 + (live || talking ? .05 : 0)) + work) * edge * h * .45;
		x === 8 ? g.moveTo(x, y) : g.lineTo(x, y);
	}
	g.stroke();
	requestAnimationFrame(draw);
})();

// ---- controls
let mode = "point", comparing = false;
$("mic").onclick = () => mic(!want);
$("undo").onclick = () => send({ type: "undo" });
$("stop").onclick = () => send({ type: "stop" });
let aimed: string | undefined; // the edit the button was for when they pressed it, as it may change before they let go
$("allow").onpointerdown = () => { aimed = $("allow").dataset.n; };
$("allow").onclick = e => { const n = e.detail ? aimed : $("allow").dataset.n; $("allow").hidden = true; send({ type: "allow", n }); };
function compare(on: boolean) { if (on === comparing) return; comparing = on; if (on) send({ type: "previous" }); else page({ type: "compare" }); }
$("before").onpointerdown = () => compare(true);
for (const e of ["pointerup", "pointerleave", "pointercancel"]) $("before").addEventListener(e, () => compare(false));
function typing(on: boolean) { $("type").hidden = !on; document.querySelector<HTMLElement>(".words")!.hidden = on; if (site && on !== document.hasFocus()) page({ type: "focus", on }); else if (on) input.focus(); if (!on) input.blur(); }
// Chrome only gives the bar the keyboard when the page hands it over.
addEventListener("focus", () => { if (!$("type").hidden) input.focus(); });
$("type").onsubmit = e => { e.preventDefault(); if (asking && input.value.trim()) { asking = false; if (macOn) showMac(); send({ type: "folder", path: input.value.trim() }); input.placeholder = "Describe a change"; } else if (input.value.trim()) { send({ type: "typed", text: input.value }); say(`“${input.value}”`, ""); } input.value = ""; typing(false); };
input.onblur = () => { if (!input.value) typing(false); };

let held = 0;
function releaseHold() {
	if (held < 0) void mic(false);
	held = 0;
}
addEventListener("pagehide", releaseHold);
document.addEventListener("visibilitychange", () => { if (document.hidden) releaseHold(); });
function key(k: { down: boolean; key: string; code: string; meta: boolean; shift: boolean; repeat: boolean; alt?: boolean; own?: boolean }) {
	if (macOn && (k.code === "Space" || k.key === "/" || mode !== "point")) return;
	if (k.code === "Space" && !k.repeat) {
		// Tap to toggle, hold to talk.
		if (k.down) { held = performance.now(); if (!want) { void mic(true, true); held = -held; } }
		else if (held) {
			const tap = performance.now() - Math.abs(held) <= 400;
			if (tap && held < 0) site?.latch();
			else if (tap || held < 0) void mic(false);
			held = 0;
		}
	} else if (k.down && question && +k.key >= 1 && +k.key <= question.options.length) send({ type: "pick", id: question.id, n: +k.key });
	else if (!k.down) { if (k.key === "\\") compare(false); }
	else if (k.key === "Escape") { if (state !== "idle" || question || player.level) send({ type: "stop" }); else page({ ...k, type: "press" }); }
	else if (k.meta && k.key.toLowerCase() === "z") send({ type: k.shift ? "redo" : "undo" });
	else if (k.key === "/") typing(true);
	else if (k.key === "\\") compare(true);
	else if (k.own) page({ ...k, type: "press" }); // the editor's keys, when the page itself doesn't have the keyboard
}
for (const type of ["keydown", "keyup"]) addEventListener(type, ev => {
	const e = ev as KeyboardEvent;
	const el = e.target as HTMLElement;
	if (el === input) { if (e.key === "Escape") { input.value = ""; typing(false); } return; }
	if (el.matches("input, select") || (e.code === "Space" && el.matches("button") && el.id !== "mic")) return;
	if (e.code === "Space" || e.key === "/" || e.key === "\\" || ((e.metaKey || e.ctrlKey) && e.key === "z")) e.preventDefault();
	const own = pinName !== "" && (/^(Arrow.*|Delete|Backspace|Enter)$/.test(e.key) && !el.matches("button") || ((e.metaKey || e.ctrlKey) && /^Key[ABCDIVX]$/.test(e.code) && !String(getSelection())));
	if (own) e.preventDefault();
	key({ down: type === "keydown", key: e.key, code: e.code, meta: e.metaKey || e.ctrlKey, shift: e.shiftKey, alt: e.altKey, repeat: e.repeat, own });
});

function pick(attr: string, value: string) { for (const b of document.querySelectorAll<HTMLElement>(`[data-${attr}]`)) b.setAttribute("aria-pressed", String(b.dataset[attr] === value)); }
for (const b of document.querySelectorAll<HTMLElement>("[data-w]")) b.onclick = () => { frame.style.setProperty("--page-width", b.dataset.w ? b.dataset.w + "px" : "100%"); pick("w", b.dataset.w!); };
for (const b of document.querySelectorAll<HTMLElement>("[data-mode]")) {
	if (site) b.textContent = b.dataset.mode === "point" ? "Edit" : "Browse";
	b.onclick = () => setMode(b.dataset.mode!);
}
pick("w", ""); pick("mode", mode);

function showHistory(m: Msg) {
	$<HTMLButtonElement>("undo").disabled = $<HTMLButtonElement>("before").disabled = !m.items.length;
	$("list").replaceChildren(...m.items.toReversed().map((e: Msg, i: number) => {
		const li = document.createElement("li"), small = document.createElement("small");
		li.textContent = e.heard || "Edit";
		small.textContent = e.changes.slice(0, 4).map((c: Msg) => c.prop === "page" ? "new page" : `${c.target} ${c.prop}${c.from && c.to ? ` ${c.from} → ${c.to}` : c.to ? ` ${c.to}` : ""}`.slice(0, 90)).join("\n") + (e.changes.length + e.more > 4 ? `\n+${e.changes.length + e.more - 4} more` : "");
		small.style.whiteSpace = "pre-line";
		if (e.at) { const when = document.createElement("time"); when.textContent = new Date(e.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); li.prepend(when); }
		li.append(small);
		if (i) { const back = document.createElement("button"); back.textContent = "Go back to here"; back.onclick = () => send({ type: "undo", to: e.n }); li.append(back); }
		return li;
	}));
}
$("historyBtn").onclick = () => { $("history").hidden = !$("history").hidden; $("historyBtn").setAttribute("aria-expanded", String(!$("history").hidden)); };

let shown = "";
function tweaks(m: Msg) {
	const box = $("tweaks"), value = (name: string) => new RegExp(`${name}:\\s*([^;}]+)`).exec(m.css)?.[1].trim() ?? "";
	const list = m.tweaks.filter((t: Msg) => /^-?[\d.]+[a-z%]*$/i.test(value(t.name)));
	box.hidden = !list.length;
	if (JSON.stringify(list) !== shown) {
		shown = JSON.stringify(list);
		box.replaceChildren(...list.map((t: Msg) => {
			const label = document.createElement("label"), out = document.createElement("output"), range = document.createElement("input");
			label.append(t.label, out, range);
			range.type = "range"; range.min = t.min; range.max = t.max; range.step = String(t.max - t.min <= 4 ? .01 : 1); range.dataset.name = t.name;
			const tune = (done: boolean) => { out.value = range.value + t.unit; send({ type: "edit", key: t.name, text: `token ${t.name} ${range.value + t.unit}\n`, label: `${t.label} ${range.value + t.unit}`, done }); };
			range.oninput = () => tune(false);
			range.onchange = () => tune(true);
			return label;
		}));
	}
	for (const range of box.querySelectorAll<HTMLInputElement>("input")) if (range !== document.activeElement || !range.matches(":active")) {
		range.value = String(parseFloat(value(range.dataset.name!)));
		(range.previousElementSibling as HTMLOutputElement).value = value(range.dataset.name!);
	}
}

const menu = $("menu");
$("project").onclick = async () => {
	if (!menu.hidden) return void (menu.hidden = true);
	const names: string[] = await (await fetch("/projects")).json();
	const go = (name: string) => location.search = "?p=" + encodeURIComponent(name);
	const item = (label: string, run: () => void) => { const b = document.createElement("button"); b.role = "menuitem"; b.textContent = label; b.onclick = run; return b; };
	menu.replaceChildren(item("New project…", () => { const n = prompt("Name the project"); if (n) go(n); }), item("Download as HTML", () => { menu.hidden = true; location.href = `/export?p=${encodeURIComponent(project)}`; }),
		document.createElement("hr"), ...names.filter(n => n !== project).map(n => item(n, () => go(n))));
	menu.hidden = false;
	const live: Msg[] = await (await fetch("/sites")).json();
	if (live.length) menu.append(document.createElement("hr"), ...live.map(s => item(`${s.name} ↗`, () => { menu.hidden = true; open(s.url); })));
};
addEventListener("pointerdown", e => { if (!menu.contains(e.target as Node) && !$("project").contains(e.target as Node)) menu.hidden = true; });
addEventListener("blur", () => menu.hidden = true);

if (site) void site.ready.then(connect); else connect();
