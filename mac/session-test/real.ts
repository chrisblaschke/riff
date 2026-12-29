// Runs a test build of Riff.app against a real Riff server, inside one test window. It sits between the two and
//   - feeds in recorded commands instead of the microphone,
//   - replaces every picture, control list and pointer reading with the test window's own, so his screen never leaves the Mac,
//   - refuses any step that isn't on the test window.
// SERVER=wss://host:port/mac bun real.ts [command...]     needs RIFF_TEST=1 install.sh and one of test/run.sh's windows open
import { $ } from "bun";
import { windowPictures } from "./window.ts";
type Msg = Record<string, any>;
const now = () => performance.now(), sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
let app: any, server: WebSocket, gen = 0, own = 1e6, win: Msg | undefined, view = 0, blocked = 0, quiet = 0, state = "", bytes = 0, live = false, heardLast = 0;
const mine = new Map<number, (r: Msg) => void>(), tap = new Set<(from: "app" | "server", m: Msg) => void>(), inFlight = new Map<number, string>();
const toApp = (m: Msg) => app.send(JSON.stringify({ ...m, gen })), test = (what: string, more: Msg = {}) => toApp({ type: "test", do: what, ...more });
const ask = (call: Msg) => new Promise<Msg>((ok, no) => { const id = own++; mine.set(id, ok); toApp({ type: "call", id, call }); setTimeout(() => { if (mine.delete(id)) no(new Error("Riff.app didn't answer")); }, 8000); });
const toServer = (m: Msg) => { const d = JSON.stringify({ ...m, gen }); bytes += d.length; if (server.readyState === 1) server.send(d); };
async function look(why = "do") {
	const number = gen, t = now(), [front, look] = await Promise.all([ask({ message: "see", window: win!.id }), ask({ message: "look", window: win!.id })]);
	if (gen !== number || (front.window && front.window.id !== win!.id)) return;
	const scoped = windowPictures(look, win!.id);
	if (!scoped.length && !front.controls) return;
	toServer({ type: "view", n: ++view, ago: Math.round(now() - t), why, pictures: scoped, front });
}
const here = (s: Msg) => s.window === win!.id || (typeof s.on === "string" && ids.has(s.on)) || (s.on?.picture && pictures.has(s.on.picture));
const ids = new Set<string>(), pictures = new Set<string>();
function learn(r: Msg) {
	if (!win || r.window?.id !== win.id) return;
	for (const line of r.controls ?? []) ids.add(String(line).trim().split(" ")[0]);
	for (const p of windowPictures(r, win.id)) pictures.add(p.picture);
}
function fromServer(m: Msg) {
	for (const t of tap) t("server", m);
	if (m.type === "state") state = m.state;
	if (m.type !== "call") return toApp(m);
	const c = m.call, answer = (reply: Msg) => toServer({ type: "reply", id: m.id, reply });
	if (c.message === "do") {
		for (const s of c.steps) if (!s.window && !s.app && !s.on) s.window = win!.id;     // "the front window" here means the test window
		if (!c.steps.every(here)) { blocked++; console.log("    blocked:", JSON.stringify(c.steps).slice(0, 200)); return answer({ status: "failed", left: c.steps.length - 1, outcomes: [{ step: 0, act: c.steps[0].act, status: "failed", why: "Only the test window is allowed." }] }); }
	} else if (c.message === "look") { c.window = win!.id; delete c.display; } else if (c.message === "see") c.window = win!.id;
	else if (!["ready", "stop", "clear", "draw", "at"].includes(c.message)) return answer({ error: "Not in this test." });
	if (m.gen !== gen) console.log("    old number from the server:", m.gen - gen);
	inFlight.set(m.id, c.message); app.send(JSON.stringify(m));
}
async function fromApp(m: Msg) {
	if (typeof m.gen !== "number" || m.gen < gen) return;
	if (m.gen > gen) { gen = m.gen; ids.clear(); pictures.clear(); }
	if (m.type === "reply" && mine.has(m.id)) { learn(m.reply); mine.get(m.id)!(m.reply); mine.delete(m.id); return; }
	for (const t of tap) t("app", m);
	if (m.type === "view") { if (live && m.why !== "settled") void look(m.why).catch(() => {}); return; }
	if (m.type === "point" || m.type === "stats" || m.type === "numbers" || m.type === "forged") return;
	if (m.type === "reply") {
		learn(m.reply);
		if (inFlight.get(m.id) === "look") m.reply = { pictures: windowPictures(m.reply, win!.id) };
		inFlight.delete(m.id);
	}
	toServer(m);
}
const hello = Promise.withResolvers<Msg>();
Bun.serve({ port: 18499, hostname: "127.0.0.1", fetch: (q, s) => s.upgrade(q) ? undefined : new Response("", { status: 404 }), websocket: { maxPayloadLength: 32 << 20,
	open(s) { app = s; },
	message(_, d) { if (typeof d !== "string") { if (new Int16Array(new Uint8Array(d).buffer).some(v => Math.abs(v) > 250)) heardLast = now(); if (server?.readyState === 1) server.send(d); return; } const m = JSON.parse(d); if (m.type === "hello") { gen = m.gen; hello.resolve(m); } else void fromApp(m); } } });
const first = await hello.promise;
server = new WebSocket(process.env.SERVER!); server.binaryType = "arraybuffer";
await new Promise((ok, no) => { server.onopen = ok; server.onerror = no; setTimeout(no, 8000); });
server.onmessage = e => { if (typeof e.data === "string") fromServer(JSON.parse(e.data)); else { quiet++; app.send(e.data); } };
server.onclose = e => console.log("server closed", e.code);
toServer(first);
test("clip", { pcm: "" }); test("press"); await sleep(600);
for (const w of (await ask({ message: "windows" })).windows) if (/Riff Test/i.test(w.title + w.app)) { const r = await ask({ message: "see", window: w.id }); if (JSON.stringify(r).includes('button \\"Send\\"')) win = w; }
if (!win) throw new Error("open a test window first");
live = true; await look("listen"); console.log("window:", win.title, "server:", process.env.SERVER);
if (process.env.LIST) { console.log((await ask({ message: "see", window: win.id })).controls.join("\n")); }
const dir = (await $`mktemp -d`.text()).trim(), times: number[] = [];
let tries = 0;
const list = process.argv.slice(2);
for (let i = 0; i < list.length; i++) {
	const stops = list[i].startsWith("stop: "), words = list[i].replace("stop: ", "");       // "stop: …" presses Stop as soon as the first step arrives
	await $`say -v Samantha -o ${dir}/a.wav --data-format=LEI16@16000 ${words}`.quiet();
	const wav = new Uint8Array(await Bun.file(`${dir}/a.wav`).arrayBuffer()); let at = Buffer.from(wav).indexOf("data") + 8;
	const pcm = new Int16Array(wav.slice(at, at + ((wav.length - at) & ~1)).buffer); let end = pcm.length; while (end > 0 && Math.abs(pcm[end - 1]) < 250) end--;
	const log: string[] = []; let him = false, began = now(), step = 0, change = 0, idle = 0, approve = false;
	const t = (from: string, m: Msg) => {
		const ms = Math.round(now() - began - end / 16);
		if (m.type === "call" && m.call.message === "do") { if (stops && !step) test("stop"); step ||= ms; log.push(`${ms} ms: ${m.call.steps.map((s: Msg) => `${s.act} ${JSON.stringify(s.on ?? s.keys ?? "")}${s.text ? ` "${s.text}"` : ""}`).join(", ")}`); }
		if (from === "app" && m.type === "reply" && m.reply.outcomes) { if (m.reply.outcomes.some((o: Msg) => o.status === "done")) change ||= ms; log.push(`${ms} ms: ${m.reply.status}${m.reply.outcomes.map((o: Msg) => o.why ? ` (${o.why})` : "").join("")}`); approve ||= m.reply.status === "needs approval"; }
		if (m.type === "user" && m.did === "took over") him = true;
		if (m.type === "user") log.push(`${ms} ms: he ${m.did}`);
		if (m.type === "call" && m.call.message === "draw") { change ||= ms; log.push(`${ms} ms: draws ${m.call.marks.map((x: Msg) => `${x.shape} on ${JSON.stringify(x.on)}`).join(", ")}`); }
		if (m.type === "caption") log.push(`${ms} ms: ${m.from}: ${m.text}`);
		if (m.type === "state" && from === "server") log.push(`${ms} ms: [${m.state}]`);
		if (m.type === "state" && m.state === "idle" && ms > 100) idle ||= ms;
	};
	tap.add(t); const pressed = now(); test("say", { pcm: Buffer.from(pcm.buffer).toString("base64") }); began = pressed;
	while (now() - began < end / 16 + 20000 && !idle && !approve && !him) await sleep(20);
	await sleep(700); tap.delete(t); if (change && !stops) times.push(change);
	console.log(`"${words}" (its sound ended at ${Math.round(heardLast - began - end / 16)} ms)\n    ${log.join("\n    ")}`);
	if (him && ++tries < 6) { console.log("    he was using the Mac; again"); i--; await sleep(1500); continue; } tries = 0;
	if (approve) { test("stop"); await sleep(500); }
}
times.sort((a, b) => a - b); console.log("end of speech to first change, ms:", times.join(" ")); console.log(`blocked: ${blocked}, speech frames: ${quiet}, sent: ${(bytes / 1e6).toFixed(1)} MB`);
test("press"); await sleep(500); await $`rm -rf ${dir}`; process.exit(0);
