// RIFF_EARS=… bun test/mac-sound-live.ts [case ...]: sounds made by voice, through the real session, ears and Astra, over a pretend music app.
// Synthetic voices only. No Mac: files go to a temporary folder. Uses the ChatGPT login.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apart } from "./apart.ts";
import { put, random, said, type Made } from "./mac-sound.ts";
import { quiet } from "./mac/speak.ts";

const window = { id: 77, pid: 9, app: "Loft", title: "Untitled song - Loft", frame: [0, 0, 1280, 800], onScreen: true };
/** Enough of an app to show that something worked: tracks, a step grid per track, sliders, a switch and a sampler. */
class Loft {
	track = "k10"; lfo = 0; sample = ""; values: Record<string, number> = { k21: 40, k22: 20, k25: 0 }; notes: Record<string, number[][]> = {}; tempo = "120"; rate = "1/4";
	get controls() {
		const on = (k: string) => this.track === k ? " selected" : "", v = this.values;
		return ['k1 button "Play" [20,20 40x24]', `k2 textField "Tempo" ="${this.tempo}" [80,20 60x24]`, 'k3 button "Import audio" [160,20 100x24]',
			`k10 button "Wobble bass" [20,80 160x40]${on("k10")}`, `k11 button "Drums" [20,130 160x40]${on("k11")}`, `k12 button "Sampler (${this.sample || "empty: drop a sound here"})" [20,180 160x40]${on("k12")}`,
			`k20 group "Step grid, 16 steps, ${this.track === "k11" ? "rows from the top: crash, ride, tom, clap, open hat, closed hat, snare, kick" : "8 notes, C4 at the top to C3: C B A G F E D C"}. ${this.notes[this.track]?.length ?? 0} notes" [200,80 640x240]`,
			`k21 slider "Filter cutoff" ="${v.k21}" [200,360 100x20]`, `k22 slider "Resonance" ="${v.k22}" [340,360 100x20]`, `k23 checkBox "Filter LFO" ="${this.lfo}" [480,360 100x20]`, `k24 popUpButton "LFO rate" ="${this.rate}" [600,360 100x20]`, `k25 slider "LFO amount" ="${v.k25}" [720,360 100x20]`];
	}
	#at(on: any): { id?: string; x?: number } { if (typeof on === "string") return { id: on }; const box = (l: string) => /\[(\d+),(\d+) (\d+)x(\d+)\]/.exec(l)!.slice(1).map(Number), l = this.controls.find(l => on?.find ? l.includes(`"${on.find}`) : (([x, y, w, h]) => on?.x >= x - 6 && on.x <= x + w + 6 && on.y >= y - 6 && on.y <= y + h + 6)(box(l))); return { id: l?.split(" ")[0], x: on?.x !== undefined && l ? on.x - box(l)[0] : undefined }; }
	act(s: any) {
		const { id, x } = this.#at(s.act === "drag" ? s.to : s.on), from = s.act === "drag" ? this.#at(s.from).id : undefined;
		if (s.act === "burst") { const list = this.notes[this.track] ??= []; for (const h of s.hits ?? []) list.push(h); return; }
		if (s.app === "Finder" && id === "k12") { this.sample = String(s.from?.find); this.track = "k12"; }
		else if (from && from in this.values && x !== undefined) this.values[from] = Math.max(0, Math.min(100, Math.round(x)));
		else if (id === "k23") this.lfo ^= 1; else if (/^k1[012]$/.test(id ?? "")) this.track = id!;
		else if (id && id in this.values && x !== undefined) this.values[id] = Math.max(0, Math.min(100, Math.round(x)));
		else if (id === "k2" && s.act === "type") this.tempo = s.text; else if (/^1\/\d+$/.test(s.on?.find ?? "")) this.rate = s.on.find;
	}
	picture() {
		const grid = Array.from({ length: 17 }, (_, i) => `line ${200 + i * 40},80 ${200 + i * 40},320`).concat(Array.from({ length: 9 }, (_, i) => `line 200,${80 + i * 30} 840,${80 + i * 30}`)).join(" ");
		const cells = (this.notes[this.track] ?? []).map(([c, r, to = c]) => `rectangle ${202 + c * 40},${82 + r * 30} ${198 + (to + 1) * 40},${78 + (r + 1) * 30}`).join(" ");
		return Bun.spawnSync(["convert", "-size", "1280x800", "xc:#222", ...(cells ? ["-fill", "#4c8", "-draw", cells] : []), "-stroke", "#666", "-draw", grid, "-stroke", "none", "-fill", "white", "-font", "DejaVu-Sans", "-pointsize", "13",
			...this.controls.flatMap(l => { const [, name, value, x, y] = /"([^"]+)"(?: ="([^"]*)")? \[(\d+),(\d+)/.exec(l)!; return name.startsWith("Step") ? [] : ["-annotate", `+${x}+${+y + 14}`, (value !== undefined ? `${name}: ${value}` : name) + (/ selected$/.test(l) ? " <" : "")]; }), "jpeg:-"]).stdout.toString("base64");
	}
}
let pictures = 0, loft = new Loft();
const picture = () => ({ picture: `p${++pictures}`, display: 1, width: 1280, height: 800, pointerInPicture: [600, 200], jpeg: loft.picture() });
const front = () => ({ window, controls: loft.controls, count: loft.controls.length, complete: true });

// What a voice detector doesn't take for a voice: a hum on a few notes, half a second each, and a mouth-made kick and hat.
const make = (ms: number, f: (t: number) => number) => Int16Array.from({ length: ms * 16 }, (_, i) => Math.max(-1, Math.min(1, f(i / 16_000))) * 8000);
const hum = (notes: number[]) => { let phase = 0; return make(notes.length * 500, t => { const u = t % .5; phase += 130.8 * 2 ** ((notes[Math.floor(t / .5)] ?? 0) / 12) * (1 + .005 * Math.sin(t * 34)) / 16_000; let s = 0; for (let h = 1; h < 8; h++) s += Math.sin(2 * Math.PI * phase * h) / h ** 2.2; return s * .6 * Math.min(1, u / .04, (.5 - u) / .07); }); };
const noise = random(5), thump = make(180, t => Math.sin(2 * Math.PI * (60 + 90 * Math.exp(-t * 30)) * t) * Math.exp(-t * 14)), hiss = make(110, t => (noise() * 2 - 1) * Math.exp(-t * 35) * .7);

type Case = { name: string; made: () => Promise<Made>; right: (steps: any[], files: string[], say: string) => string | undefined };
const all = () => Object.values(loft.notes).flat();
const placed = (want: number[]) => () => { const got = [...new Set(all().map(n => n[0]))].sort((a, b) => a - b); return got.join() === want.join() ? undefined : `steps ${got.join(" ") || "none"}, wanted ${want.join(" ")}`; };
// A session has one speaker: changing synthetic voices between turns trips Riff’s speaker check.
const cases: Case[] = [
	{ name: "wah-slow", made: async () => put(await said("Make a sound like", "paul"), [await said("Wah!", "paul"), await said("Wah.", "paul")], [0, 500, 1000, 1500]), right: () => placed([0, 4, 8, 12])() ?? (loft.lfo && loft.values.k25 > 0 ? undefined : "the filter doesn't move") },
	{ name: "wah-fast", made: async () => put(await said("Make the bass go like", "paul"), [await said("Wah!", "paul"), await said("Wah.", "paul")], [0, 250, 500, 750, 1000, 1250], { noise: 18 }), right: placed([0, 2, 4, 6, 8, 10]) },
	{ name: "chops", made: async () => put(await said("Chop up my voice at this speed.", "paul"), [await said("Surprise!", "paul"), await said("Surprise.", "paul")], [0, 750, 1500, 2250], { gap: 350 }), right: (s, files, say) => files.filter(f => f.endsWith(".wav")).length < 2 ? "no files" : loft.sample ? /loop/i.test(loft.sample) ? placed([0])() : placed([0, 6, 12, 18])() : /music|folder|riff/i.test(say) ? undefined : "nothing placed" },
	{ name: "hum", made: async () => put(await said("Add a melody that goes like this", "paul"), [hum([0, 4, 7, 4])], [0], { gap: 450 }), right: () => { const rows = all().sort((a, b) => a[0] - b[0]).map(n => n[1]); return placed([0, 4, 8, 12])() ?? (rows.join() === "7,5,3,5" ? undefined : `rows ${rows.join(" ")}`); } },
	{ name: "beat", made: async () => put(await said("Make the drums go like this", "paul"), [thump, hiss], [0, 250, 500, 750, 1000, 1250, 1500, 1750], { gap: 450 }), right: placed([0, 2, 4, 6, 8, 10, 12, 14]) },
	{ name: "plain", made: async () => put(new Int16Array(), [await said("Turn the resonance up to fifty.", "paul")], [0]), right: () => Math.abs(loft.values.k22 - 50) < 9 ? undefined : `resonance ${loft.values.k22}` },
];
if (!process.env.RIFF_EARS) throw Error("Set RIFF_EARS, as Riff has it");
let failures = 0;
const pick = process.argv.slice(2), folder = mkdtempSync(join(tmpdir(), "riff-sounds-")), login = "sound@example.invalid";
const server = Bun.spawn([process.execPath, "server/index.ts"], { env: { ...process.env, PORT: "0", RIFF_USERS: login, ...apart(), RIFF_SOUNDS: folder, RIFF_MAC_TIMING: "0" }, stdout: "pipe", stderr: "inherit" });
try {
	const out = server.stdout.getReader(), text = new TextDecoder(); let first = text.decode((await out.read()).value);
	const port = /127\.0\.0\.1:(\d+)/.exec(first)?.[1]; if (!port || port === "18470") throw Error("No isolated server");
	let cold = true, measured = false;
	void (async () => { for (;;) { const r = await out.read(); if (r.done) break; const s = text.decode(r.value); if (/mac sound hits/.test(s)) measured = true; if (/mac sound hits|words=/.test(s)) process.stdout.write("   " + s); } })();
	for (const c of cases.filter(c => !pick.length || pick.includes(c.name))) {
		const ws = new WebSocket(`ws://127.0.0.1:${port}/mac`, { headers: { "tailscale-user-login": login } } as any);
		await new Promise<void>((ok, no) => { ws.onopen = () => ok(); ws.onerror = () => no(Error("Upgrade failed")); });
		measured = false;
		if (cold) { await Bun.sleep(15_000); cold = false; } // The first Mac connection starts the ears.
		const before = new Set(new Bun.Glob("**/*.wav").scanSync(folder));
		loft = new Loft(); let n = 0; const send = (m: object) => ws.send(JSON.stringify({ gen: 1, ...m })), view = (why: string) => send({ type: "view", n: ++n, ago: 0, why, pictures: [picture()], front: front() });
		send({ type: "hello", build: "synthetic", displays: [{ id: 1, frame: [0, 0, 1280, 800] }], apps: [{ name: "Loft", running: true }, { name: "Finder", running: true }] }); send({ type: "listen", on: true }); view("listen");
		const made = await c.made(), steps: any[] = [], says: string[] = [], pcm = made.pcm; let begun = 0, act: number | undefined, idle: number | undefined;
		const at = () => Math.round(performance.now() - begun - made.end);
		ws.onmessage = ({ data }) => {
			if (typeof data !== "string") return; const m = JSON.parse(data);
			if (m.type === "caption") { console.log(`   ${at()} ${m.from}: ${m.text}`); if (m.from !== "you") says.push(m.text); }
			if (m.type === "question") { console.log("   asks:", m.question); says.push(m.question); idle = at(); }
			if (m.type === "state") idle = m.state === "idle" ? at() : undefined;
			if (m.type !== "call") return; const reply = (reply: object) => setTimeout(() => send({ type: "reply", id: m.id, reply }), 60);
			if (m.call.message === "see") reply(front()); else if (m.call.message === "look") reply({ pictures: [picture()] });
			else if (m.call.message === "do") { act ??= at(); for (const s of m.call.steps) { steps.push(s); loft.act(s); console.log(`   ${at()} ${JSON.stringify(s).slice(0, 420)}`); } reply({ status: "done", left: 0, outcomes: m.call.steps.map((s: any, step: number) => ({ step, act: s.act, status: "done", ...(s.act === "burst" && { changed: ["all spots look different"] }) })) }); view("do"); }
			else reply({});
		};
		console.log(`\n${c.name}`); view("speech"); begun = performance.now();
		for (let k = 0; at() < 45_000 && !(idle !== undefined && at() > idle + 2500 && idle > 0); k++) { await Bun.sleep(Math.max(0, begun + k * 20 - performance.now())); if (k % 50 === 8 && k < 60) view("speech"); ws.send((k + 1) * 320 <= pcm.length ? pcm.slice(k * 320, (k + 1) * 320) : new Int16Array(320)); }
		const files = [...new Bun.Glob("**/*.wav").scanSync(folder)].filter(f => !before.has(f)), wrong = measured !== (c.name !== "plain") ? "wrong listening path" : c.name !== "chops" && files.length ? "unexpected voice file" : c.right(steps, files, says.join(" "));
		if (wrong) failures++;
		console.log(`${wrong ? "WRONG: " + wrong : "right"}; first step ${act ?? "-"} ms, done ${idle ?? "-"} ms after the last sound${files.length ? "; " + files.join(", ") : ""}`); ws.close();
	}
} finally { server.kill(); quiet(); await server.exited; }
process.exit(failures ? 1 : 0);
