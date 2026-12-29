// bun test/mac-replay.ts 3 [--legacy] [--trace]
// Replay the scoped real.ts bridge, without a Mac. Synthetic voice, screen and
// 40ms native responses; the WS server, VAD, shortcuts and Astra are real.
import { speak } from "../server/pocket.ts";
import { apart } from "./apart.ts";
import { windowPictures } from "../mac/session-test/window.ts";

const legacy = process.argv.includes("--legacy"), trace = process.argv.includes("--trace");
const window = { id: 392115, pid: 36852, app: "Riff Test a", title: "Riff Test A", frame: [900, 600, 700, 442], onScreen: true };
// App.swift, See.swift: AX lines are in screen points, not window pixels.
const controls = [
	'k71 button "Add" [910,632 80x30]', 'k72 staticText "Count 0" [1000,637 100x20]', 'k73 button "Nothing" [1100,632 90x30]',
	'k74 button "Send" [910,667 80x30]', 'k75 button "Delete" [1000,667 80x30]', 'k76 button "Ask" [1100,667 90x30]',
	'k77 checkBox "Loud" ="0" [910,705 80x22]', 'k78 popUpButton "Size" ="Small" [1000,704 120x26]',
	'k79 textField "Name" [910,738 200x24]', 'k80 passwordField "Password" [1120,738 120x24]', 'k81 textArea "Notes" [911,773 320x80]',
	...Array.from({ length: 8 }, (_, i) => `k${82+i} row "Row ${i+1}" [910,${873+19*i} 300x19]`),
];
const front = { window, controls, count: controls.length, complete: true, readMs: 17.5, ms: 21.5 };
const img = Bun.spawnSync(["convert", "-size", "700x442", "xc:#eee", "-font", "DejaVu-Sans", "-pointsize", "13", "-fill", "white", "-draw", "rectangle 10,173 340,251 rectangle 10,262 340,432 rectangle 350,32 690,432", "-fill", "black", "-annotate", "+280+17", window.title,
	...controls.flatMap(line => { const [, label, x, y] = /"([^\"]+)".*\[(\d+),(\d+)/.exec(line)!; return ["-annotate", `+${+x-890}+${+y-584}`, label]; }), "jpeg:-"]);
if (img.exitCode) throw Error("Install ImageMagick");
let n = 0;
const look = () => ({ window, picture: `p${++n}`, width: 700, height: 442, pointer: [936, 640], pointerInPicture: [36,40], jpeg: img.stdout.toString("base64"), bytes: img.stdout.length, captured: Date.now()/1000 });
const pictures = (r: any) => legacy ? r.pictures : windowPictures(r, window.id);
const cases = [
	["scroll", "Scroll down."], ["click", "Click the add button."],
	["type", "Type buy milk and eggs in the notes field."], ["draw", "Show me where the delete button is."],
];
async function synth(words: string) {
	const parts: Uint8Array[] = [];
	for await (const c of speak(words, new AbortController().signal)) parts.push(new Uint8Array(c.buffer, c.byteOffset, c.byteLength));
	const buf = Buffer.concat(parts), src = new Int16Array(buf.buffer, buf.byteOffset, buf.byteLength/2);
	const pcm = Int16Array.from({ length: Math.floor(src.length / 1.5) + 320 }, (_, i) => src[Math.floor(i*1.5)] ?? 0);
	const end = pcm.findLastIndex(v => Math.abs(v) > 250) / 16;
	if (end < 0) throw Error("Empty voice");
	return { pcm, end };
}
const login = "replay@example.invalid";
const server = Bun.spawn([process.execPath, "server/index.ts"], { env: { ...process.env, PORT: "0", RIFF_USERS: login, ...apart(), RIFF_MAC_TIMING: trace ? "1" : "0" }, stdout: "pipe", stderr: "inherit" });
try {
	const out = server.stdout.getReader(), start = await out.read();
	const port = /127\.0\.0\.1:(\d+)/.exec(new TextDecoder().decode(start.value))?.[1];
	if (!port || port === "18470" || port === "8475") throw Error("No isolated server");
	void (async () => { for (;;) { const r = await out.read(); if (r.done) break; if (trace) process.stderr.write(r.value); } })();
	const ws = new WebSocket(`ws://127.0.0.1:${port}/mac`, { headers: { "tailscale-user-login": login } } as any);
	await new Promise<void>((ok,no) => { ws.onopen = () => ok(); ws.onerror = () => no(Error("Upgrade failed")); });
	let gen = Date.now();
	const send = (m: object) => ws.send(JSON.stringify({ ...m, gen }));
	function view(why: string) {
		const list = pictures(look());
		if (list) send({ type: "view", n, ago: 40, why, pictures: list, front });
	}
	send({ type: "hello", build: "synthetic", displays: [{ id: 1, frame: [0,0,1600,1100] }] });
	gen++; send({ type: "listen", on: true }); view("listen");
	const clips = [];
	for (const [name, words] of cases) clips.push({ name, ...await synth(words) });
	for (let rep = 1; rep <= (Number(process.argv[2]) || 1); rep++) for (const { name, pcm, end } of clips) {
		if (name === cases[0][0]) {
			// No hints from previous repetitions about the hidden window.
			if (rep > 1) {
				gen++; send({ type: "listen", on: false });
				gen++; send({ type: "listen", on: true }); view("listen");
			}
			for (let k = 0; k < 30; k++) { ws.send(new Uint8Array(640)); await Bun.sleep(20); }
		}
		const zero = performance.now() + end, ms = () => Math.round(performance.now() - zero);
		console.log(JSON.stringify({ start: name, rep, legacy, model: "gpt-6.3-astra", timeout: 20000, speechEnd: Math.round(Date.now()+end) }));
		let working: number | undefined, caption: number | undefined, first: number | undefined, done: number | undefined, change: number | undefined, correct = false;
		const reads: number[] = [];
		ws.onmessage = ({ data }) => {
			if (typeof data !== "string") return;
			const { type, gen: g, call, id, state, from } = JSON.parse(data);
			if (g !== gen) return;
			if (type === "state" && state === "working") working ??= ms();
			if (type === "state" && state === "idle" && working !== undefined) done = ms();
			if (type === "caption" && from === "you") caption ??= ms();
			if (type !== "call") return;
			const reply = (reply: object) => send({ type: "reply", id, reply });
			if (call.message === "see" || call.message === "look") {
				reads.push(ms());
				setTimeout(() => { const single = look(); reply(call.message === "see" ? front : legacy ? single : { pictures: pictures(single) }); }, 40);
			} else if (call.message === "do" || call.message === "draw") {
				const s = call.steps?.[0];
				if (first === undefined) {
					first = ms();
					// Score the first dispatch, not a spoken claim or a later correction.
					if (name === "draw") correct = !!call.marks?.some((m: any) => m.on === "k75");
					if (name === "scroll") correct = s?.act === "scroll" && s.by[1] > 0;
					if (name === "click") correct = ["press", "click"].includes(s?.act) && s.on === "k71";
					if (name === "type") correct = s?.act === "type" && s.on === "k81" && /^buy milk and eggs\.?$/i.test(s.text);
				}
				setTimeout(() => {
					change ??= ms();
					if (call.message === "draw") return reply({ drawn: call.marks.length });
					reply({ status: "done", left: 0, outcomes: call.steps.map((s: any, step: number) => ({ act: s.act, step, status: "done" })) }); view("do");
				}, 40);
			} else reply({});
		};
		// Voice.pretend: one 320-sample frame immediately, then every 20ms,
		// including silence. Eyes pushes speech and do; real.ts strips points.
		for (let k = 0; ms() < 20000 && (done === undefined || ms() < done + 700); k++) {
			await Bun.sleep(Math.max(0, zero-end + k*20 - performance.now()));
			if (k === 8) view("speech");
			ws.send((k+1)*320 <= pcm.length ? new Uint8Array(pcm.buffer, k*640, 640) : new Uint8Array(640));
		}
		console.log(JSON.stringify({ name, rep, working, caption, reads, first, change, done, correct }));
	}
	ws.close();
} finally { server.kill("SIGTERM"); await server.exited; }
process.exit();
