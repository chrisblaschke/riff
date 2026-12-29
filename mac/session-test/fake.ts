// A stand-in for Riff's server, to test Riff.app's half of docs/mac-link.md against a test build (RIFF_TEST=1 install.sh).
// It keeps everything in memory and prints only counts and times. Run: bun fake.ts [part of a test's name]
type Msg = Record<string, any>;
type Got = { t: number; m?: Msg; b?: Uint8Array; size: number };
const got: Got[] = [], waiting = new Set<() => void>(), sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
let ws: any, connections = 0, origin: string | null = null, id = 0, failed = 0, gen = 0, closed = false;
const now = () => performance.now();
Bun.serve({
	port: 18499, hostname: "127.0.0.1",
	fetch(req, server) { if (closed) return new Response("", { status: 503 }); origin = req.headers.get("origin"); return server.upgrade(req) ? undefined : new Response("", { status: 404 }); },
	websocket: {
		maxPayloadLength: 32 << 20, perMessageDeflate: false,
		open(s) { ws = s; connections++; for (const w of waiting) w(); },
		message(_, d) { if (typeof d === "string") { const g = JSON.parse(d).gen; if (typeof g !== "number" || g < gen) { failed++; console.log("  FAIL a message with a missing or older number:", JSON.parse(d).type); } else gen = g; } got.push(typeof d === "string" ? { t: now(), m: JSON.parse(d), size: d.length } : { t: now(), b: new Uint8Array(d), size: d.length }); for (const w of waiting) w(); },
	},
});
async function until<T>(what: string, find: () => T | undefined | false, ms = 5000): Promise<T> {
	const end = now() + ms;
	for (;;) {
		const found = find(); if (found) return found;
		if (now() > end) throw new Error(`no ${what} within ${ms} ms`);
		await new Promise<void>(r => { const w = () => { waiting.delete(w); clearTimeout(t); r(); }; const t = setTimeout(w, 20); waiting.add(w); });
	}
}
const send = (m: Msg) => ws.send(JSON.stringify({ gen, ...m })), test = (what: string, more: Msg = {}) => send({ type: "test", do: what, ...more });
const since = (n: number, type: string) => got.slice(n).filter(g => g.m?.type === type);
const next = (n: number, type: string, ok = (_: Msg) => true, ms = 5000) => until(type, () => since(n, type).find(g => ok(g.m!)), ms);
async function call(c: Msg, ms = 8000): Promise<Msg> { const n = got.length, i = ++id; send({ type: "call", id: i, call: c }); return (await next(n, "reply", m => m.id === i, ms)).m!.reply; }
async function stats() { const n = got.length; test("stats"); return (await next(n, "numbers")).m!; }
const q = (xs: number[], p: number) => xs.length ? Math.round([...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]) : NaN;
const spread = (xs: number[]) => `median ${q(xs, .5)}, 95th ${q(xs, .95)}, worst ${q(xs, 1)} (${xs.length})`;
function check(ok: unknown, what: string) { console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; }
const pcm = async (name: string) => new Uint8Array(await Bun.file(`${import.meta.dir}/../../test/${name}.pcm`).arrayBuffer());
const press = () => test("press");
async function start(clip = new Uint8Array(0)) { test("clip", { pcm: Buffer.from(clip).toString("base64") }); const n = got.length; press(); await next(n, "listen", m => m.on); return n; }
async function end() { const n = got.length; press(); await next(n, "listen", m => !m.on); return n; }
const joined = (n: number) => { const parts = got.slice(n).filter(g => g.b); const all = new Uint8Array(parts.reduce((a, g) => a + g.b!.length, 0)); let at = 0; for (const p of parts) { all.set(p.b!, at); at += p.b!.length; } return all; };

const tests: Record<string, () => Promise<void>> = {
	async "nothing outside a session"() {
		const n = got.length, r = await call({ message: "look" });
		check(r.error && !r.pictures, `look refused: ${r.error}`);
		await sleep(1500);
		check(got.slice(n).every(g => g.m?.type === "reply"), `${got.length - n} message(s) while idle, all replies`);
	},
	async "start, sound and stop"() {
		const clip = await pcm("a");
		for (let i = 0; i < 5; i++) { await start(i ? undefined : clip); if (!i) { const n = got.findLastIndex(g => g.m?.type === "listen"); await sleep(clip.length / 32 + 600); const heard = joined(n), whole = clip.length - clip.length % 640; check(Buffer.compare(Buffer.from(heard.subarray(0, whole)), Buffer.from(clip.subarray(0, whole))) === 0, `the clip arrived whole, ${heard.length / 640} pieces`); check(got.slice(n).filter(g => g.b).every(g => g.b!.length === 640), "every piece is 20 ms"); check(since(n, "view").some(g => g.m!.why === "speech"), "a view when speech started"); }
			const e = await end(); await sleep(400); const after = got.slice(got.findLastIndex(g => g.m?.type === "listen") + 1);
			check(!after.length, `${after.length} messages after the session ended`); check(since(e, "user").some(g => g.m!.did === "stop"), "said stop"); }
		const s = await stats();
		console.log("  shortcut to bar, ms:", spread(s.notes["bar shown"])); check(q(s.notes["bar shown"], 1) < 100, "bar within 100 ms"); check(!s.visible, "bar gone");
	},
	async "views and pointing"() {
		await start(); await sleep(1000);
		const a = await stats(), n = got.length; await sleep(20000); const b = await stats();
		const views = since(n, "view"), points = since(n, "point"), secs = b.up - a.up;
		const ages = views.map(v => v.m!.ago), arrive = views.map(v => Math.max(...v.m!.pictures.map((p: Msg) => performance.timeOrigin + v.t - p.captured * 1000)));
		const gaps = views.slice(1).map((v, i) => v.t - views[i].t), last = views.map(v => v.m!.why).reduce((o: Msg, w) => (o[w] = (o[w] ?? 0) + 1, o), {});
		console.log(`  ${secs.toFixed(0)} s: ${views.length} views ${JSON.stringify(last)}, ${points.length} points`);
		console.log("  view age when sent, ms:", spread(ages)); console.log("  picture age on arrival, ms:", spread(arrive)); console.log("  view size, KB:", spread(views.map(v => v.size / 1024)));
		console.log("  point age, ms:", spread(points.map(p => p.m!.ago))); console.log("  front:", views.map(v => v.m!.front.ms ?? -1).join(" "));
		console.log(`  CPU: ${((b.cpu - a.cpu) / secs * 100).toFixed(1)}% of one core`);
		check(gaps.every(g => g > 200), `closest two views ${q(gaps, 0)} ms apart`); check(views.every(v => v.m!.pictures.every((p: Msg) => p.width <= 1600 && p.jpeg)), "pictures at most 1600 wide");
		await end();
	},
	async "burst of views"() {
		await start(); await sleep(600);
		const n = got.length, a = await stats(), t = now();
		while (now() - t < 5000) { send({ type: "call", id: ++id, call: { message: "status" } }); test("look"); await sleep(50); }
		const b = await stats(), views = since(n, "view");
		const arrive = views.map(v => Math.max(...v.m!.pictures.map((p: Msg) => performance.timeOrigin + v.t - p.captured * 1000)));
		console.log(`  ${(views.length / 5).toFixed(1)} a second; picture age on arrival, ms: ${spread(arrive)}; sent age ${spread(views.map(v => v.m!.ago))}`); console.log("  view size, KB:", spread(views.map(v => v.size / 1024)));
		console.log(`  CPU at that rate: ${((b.cpu - a.cpu) / (b.up - a.up) * 100).toFixed(1)}% of one core`); check(views.length <= 22, "at most 4 a second");
		await end();
	},
	async "refusals"() {
		await start();
		check(/Only the user/.test((await call({ message: "approve", token: "x", allow: true })).error), "approve refused");
		check((await call({ message: "relaunch" })).error, "unknown message refused");
		check((await call({ message: "status" })).displays, "status answered");
		const n = got.length; test("mute"); await sleep(300); const m = got.slice(n).filter(g => g.b).slice(3); check(m.length > 8 && m.every(g => g.b!.every(x => !x)), "muted sends silence");
		test("typed", { text: "hello there" }); check((await next(n, "typed")).m!.text === "hello there", "typed text");
		const f = (await stats()).front, before = f; await sleep(200); check((await stats()).front === before, `front app untouched`);
		await end();
	},
	async "stop holds what was already sent"() {
		await start(); const w = await call({ message: "windows" }), win = w.windows.find((x: Msg) => x.app === "RiffTest" || /Riff Test/.test(x.title));
		if (!win) { console.log("  skipped: no test window"); await end(); return; }
		const n = got.length, late = { type: "call", id: ++id, gen, call: { message: "do", steps: [{ act: "click", on: { find: "nothing like this" }, window: win.id }] } };
		test("stop", { then: late }); const r = (await next(n, "reply", m => m.id === late.id)).m!.reply;
		check(r.status === "stopped", `a step sent before the server knew: ${r.status}`); check(since(n, "user").some(g => g.m!.did === "stop"), "server told");
		await sleep(200); const again = await call({ message: "do", ifBusy: "wait", steps: [{ act: "click", on: { find: "nothing like this" }, window: win.id }] }); const him = since(n, "user").some(g => g.m!.did === "took over"); check(him || again.status !== "stopped", `afterwards steps run again: ${again.status}, ${him ? "he used the Mac meanwhile" : again.outcomes?.[0]?.why}`);
		await end();
	},
	async "approval"() {
		await start(); const w = await call({ message: "windows" }); let win: Msg | undefined;
		for (const x of w.windows) if (/Riff Test/i.test(x.title + x.app) && JSON.stringify(await call({ message: "see", window: x.id })).includes('button \\"Send\\"')) win = x;
		if (!win) { console.log("  skipped: no test window"); await end(); return; }
		const r = await call({ message: "do", ifBusy: "wait", steps: [{ act: "click", on: { find: "Send" }, window: win.id }] });
		check(r.status === "needs approval", `Send: ${r.status} ${r.outcomes?.[0]?.why ?? ""}`);
		const n = got.length; test("forge"); const f = (await next(n, "forged", undefined, 9000)).m!; console.log("  key fields seen (pid, state, mark):", JSON.stringify(f.keysSeen), f.button);
		check(f.asked && f.stillAsking && !f.granted, "synthetic keys, clicks and presses didn't approve"); check(!since(n, "user").length, "nothing reported as his choice");
		await end();
	},
	async "offline"() {
		// He talks, the connection drops, he presses Stop, and it comes back. Nothing from before or during may act.
		const clip = new Int16Array(16 * 6000).map((_, i) => 1000 + Math.floor(i / 320)); await start(new Uint8Array(clip.buffer)); await sleep(500);
		const old = gen, c = connections, n = got.length; test("later", { ms: 400, then: { do: "stop" } }); test("later", { ms: 600, then: { do: "typed", text: "typed while offline" } }); await sleep(30); closed = true; ws.close(); const down = now();
		await sleep(1200); closed = false; await until("new connection", () => connections > c); const back = now() - down; await next(n, "listen"); await sleep(500);
		const at = got.findLastIndex(g => g.m?.type === "hello"), heard = new Int16Array(joined(at).buffer), first = heard[0] - 1000;
		check(!got.slice(n, at).some(g => g.b && g.t > down + 100), "nothing arrived while it was down"); check(heard.length > 1600 && first * 20 > 500 + back - 150, `the first sound after it is from ${first * 20} ms, not from before (${Math.round(500 + back)} ms)`);
		check(!since(n, "typed").length, "typed text wasn't kept"); check(gen > old, "the number went up");
		const r = await call({ message: "see" }); const stale = got.length, i = ++id; send({ type: "call", id: i, gen: old, call: { message: "do", steps: [{ act: "wait", ms: 1 }] } }); check((await next(stale, "reply", m => m.id === i)).m!.reply.status === "stopped", "a call from before is refused"); check(!/before the user/.test(r.error ?? ""), "a new one isn't");
		await end();
	},
	async "his own input"() {
		await start(); await sleep(300);
		const n = got.length, g = gen;
		for (const state of ["hearing", "working"]) { send({ type: "state", state }); await sleep(50); for (let i = 0; i < 6; i++) { test("move"); await sleep(60); } test("key"); test("click"); await sleep(200); }
		check(gen === g && !since(n, "user").length, "moving, typing and clicking never stop Riff");
		const m = got.length; send({ type: "muted", on: true }); check((await next(m, "muted")).m!.on === true, "asked to stop listening, it mutes");
		test("stop"); await sleep(200); check(since(n, "user").some(x => x.m!.did === "stop") && gen > g, "Stop does");
		await end();
	},
	async "look at the bar"() {
		await start(); send({ type: "state", state: "working", doing: "Opening Notes" }); await sleep(500);
		const s = await stats(), d = (await call({ message: "status" })).displays.find((d: Msg) => s.bar[0] >= d.frame[0] && s.bar[0] < d.frame[0] + d.frame[2]);
		const raw = async (drawings: boolean) => Buffer.from((await call({ message: "look", display: d.id, drawings, quality: .95 })).pictures[0].jpeg, "base64");
		// Crops to one area in memory. Only the bar itself is ever written out, and only when OUT is set.
		const crop = async (jpeg: Buffer, box: number[], out = "-") => { const run = Bun.spawn(["ffmpeg", "-y", "-loglevel", "error", "-i", "-", "-vf", `crop=${[box[2], box[3], box[0] - d.frame[0], box[1] - d.frame[1]].map(Math.round).join(":")}`, ...(out === "-" ? ["-f", "rawvideo", "-pix_fmt", "rgb24"] : []), out], { stdin: jpeg, stdout: "pipe" }); return new Uint8Array(await new Response(run.stdout).arrayBuffer()); };
		const save = async (name: string) => { if (process.env.OUT) await crop(await raw(true), (await stats()).bar, `${process.env.OUT}/${name}.png`); };
		const differs = async (box: number[]) => { const [a, b] = [await crop(await raw(true), box), await crop(await raw(false), box)]; let n = 0; for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 40) n++; return Math.round(n / a.length * 100); };
		const bar = await differs(s.bar), cursor = await differs([s.bar[0] + s.bar[2] / 2 - 5, s.bar[1] + s.bar[3] + 20, 130, 50]);
		check(bar > 5, `the bar is on screen and not in the pictures (${bar}% of its area differs)`); check(cursor > 5, `so are Riff's cursor and its label (${cursor}%)`);
		if (cursor <= 5) { const y = d.frame[1] * 2 + d.frame[3] - (s.bar[1] + s.bar[3]) - 75; console.log("  mirrored:", await differs([s.bar[0] + s.bar[2] / 2 - 5, y, 130, 60]), "%"); }
		await save("working"); send({ type: "state", state: "idle" });
		send({ type: "question", id: 3, question: "Which note do you mean, the packing list or the trip plan?", options: ["Packing list", "Trip plan"] }); await sleep(400); await save("question");
		send({ type: "question", id: 3, question: "" }); send({ type: "caption", from: "riff", text: "Done. I moved the packing list to the top of the page.", final: true }); await sleep(400); await save("caption");
		await end();
	},
	async "microphone"() {
		// The only test that opens it. The sound is counted and thrown away. SECONDS sets how long.
		if (process.argv[2] !== "microphone") { console.log("  skipped: run it by name, with the user's agreement"); return; }
		const secs = Number(process.env.SECONDS ?? 10); test("microphone", { on: true });
		for (let i = 0; i < 3; i++) {
			const n = got.length; press(); await next(n, "listen", m => m.on); await sleep((i ? 2 : secs) * 1000); const bits = got.slice(n).filter(g => g.b);
			const gaps = bits.slice(1).map((g, k) => g.t - bits[k].t); console.log(`  ${bits.length} pieces, ${(bits.length / (((bits.at(-1)?.t ?? 0) - (bits[0]?.t ?? 0)) / 1000)).toFixed(1)} a second, longest gap ${q(gaps, 1)} ms`);
			for (const g of bits) g.b = undefined; check(bits.length > 50, "sound arrived"); await end(); await sleep(500);
		}
		const s = await stats(); console.log("  microphone opened in, ms:", s.notes["microphone opened"], "shortcut to first sound:", s.notes["first sound"]); test("microphone", { on: false });
	},
	async "its own voice"() {
		// Riff says the clip. The pretend microphone hears a quieter copy 60 ms later, and then him, talking over it.
		const c = new Int16Array((await pcm("a")).buffer), b = new Int16Array((await pcm("a")).buffer), up = new Int16Array(Math.floor(c.length * 1.5)), delay = 960;
		for (let i = 0; i < up.length; i++) { const x = i / 1.5, k = Math.floor(x); up[i] = c[k] + ((c[k + 1] ?? 0) - c[k]) * (x - k); }
		const speak = () => { const m = new Uint8Array(4 + up.byteLength); new DataView(m.buffer).setUint32(0, 7, true); m.set(new Uint8Array(up.buffer), 4); ws.send(m); };
		for (const [name, loud] of [["alone", 0], ["he talks over it", 1]] as const) {
			const from = 24000, mix = new Int16Array(16000 + c.length + b.length);
			for (let i = 0; i < c.length; i++) mix[8000 + delay + i] = c[i] * .3;
			if (loud) for (let i = 0; i < b.length; i++) mix[8000 + from + i] = Math.max(-32768, Math.min(32767, mix[8000 + from + i] + b[i]));
			await start(new Uint8Array(mix.buffer)); send({ type: "state", state: "idle" }); const n = got.length; await sleep(470); speak(); await sleep(c.length / 16 + 700);
			const heard = joined(n), x = new Int16Array(heard.buffer), first = x.findIndex(v => v !== 0) / 16;
			if (loud) check(x.some(v => Math.abs(v) > 500), `${name}: his voice got through, ${Math.round(first)} ms in`); else check(x.filter(v => Math.abs(v) > 500).length < 50, `${name}: Riff heard ${x.filter(v => Math.abs(v) > 500).length} loud samples of itself`);
			await end();
		}
	},
};
await until("Riff", () => got.find(g => g.m?.type === "hello"), 60000);
console.log("connected; origin header:", origin, "displays:", JSON.stringify(got[0].m!.displays), "build", got[0].m!.build); await sleep(300);
for (const [name, run] of Object.entries(tests)) if (!process.argv[2] || name.includes(process.argv[2])) { console.log(name); try { await run(); } catch (e) { failed++; console.log("  FAIL", (e as Error).message); const s = await stats().catch(() => undefined); if (s?.visible) press(); await sleep(500); } got.length = 1; }
console.log(failed ? `${failed} failed` : "all passed"); process.exit(failed ? 1 : 0);
