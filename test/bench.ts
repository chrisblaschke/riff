// bun test/bench.ts [case ...] — launches a private Riff and real Chrome. First run needs ssh to a Mac with say and local ffmpeg.
// --record only caches clips (no Astra). A full run spends ~35 priority requests, including speculative prefixes.
import { mkdir, mkdtemp } from "node:fs/promises";
import { chromium } from "playwright-core";

const tmp = "/tmp/riff-speed", port = 18481, url = `http://127.0.0.1:${port}`;
const html = `<!doctype html><html><head><title>Trips</title></head><body>
<h1>Day trips</h1><p>Pick a route</p><nav><button class="north">North</button><button class="east">East</button><button class="west">West</button></nav>
</body></html>`;
const css = `h1 { font-size: 40px; } p { font-size: 20px; } nav { display:flex; gap:12px; } button { padding:16px; font-size:16px; border-radius:4px; }`;
const initial = { title: "Day trips", heading: 40, subtitle: 20, labels: "North East West", sizes: "16 16 16", corners: "4 4 4", gap: 12 };
type Case = { name: string; voice: string; rate: number; words: string; noise?: number; seed?: number; pin?: string; point?: string; then?: string; last?: string; want: Partial<typeof initial> };
const cases: Case[] = [
	{ name: "size", voice: "Samantha", rate: 215, words: "Headline, sixty pixels", want: { heading: 60 } },
	{ name: "point", voice: "Karen", rate: 200, words: "Call this Start", point: ".east", want: { labels: "North Start West" } },
	{ name: "bigger", voice: "Daniel", rate: 165, words: "A bit bigger", point: "h1", want: { heading: 44 } },
	{ name: "half", voice: "Moira", rate: 175, words: "Halfway back", seed: 80, want: { heading: 60 } },
	{ name: "undo", voice: "Rishi", rate: 180, words: "Undo", seed: 80, want: { heading: 40 } },
	{ name: "pin", voice: "Samantha", rate: 220, words: "Rename this Go", pin: ".west", point: ".east", want: { labels: "North East Go" } },
	{ name: "correct", voice: "Karen", rate: 212, words: "Headline fifty, no, sixty", want: { heading: 60 } },
	{ name: "pause", voice: "Daniel", rate: 210, words: "Set the subtitle to|thirty pixels", want: { subtitle: 30 } },
	{ name: "noise", voice: "Moira", rate: 165, words: "Gap, twenty pixels", noise: 300, want: { gap: 20 } },
	{ name: "one", voice: "Samantha", rate: 225, words: "Make this font twenty pixels", point: ".east", noise: 180, want: { sizes: "16 20 16" } },
	{ name: "these", voice: "Daniel", rate: 185, words: "Give these two|square corners", point: ".north", then: ".east", want: { corners: "0 0 4" } },
	{ name: "between", voice: "Samantha", rate: 215, words: "Move this|between here|and here", point: ".west", then: ".north", last: ".east", want: { labels: "North West East" } },
	{ name: "multi", voice: "Karen", rate: 208, words: "Headline sixty pixels, subtitle thirty pixels", want: { heading: 60, subtitle: 30 } },
	{ name: "chatter", voice: "Rishi", rate: 195, words: "Hey Jim, lunch at noon?", noise: 150, want: {} },
	{ name: "cancel", voice: "Samantha", rate: 220, words: "Remove this|actually never mind", point: ".east", want: {} },
];

// Separate phrases give an exact mouse cue and a controlled pause. Trim *before* mixing repeatable noise;
// measure from the last audible sample, not from the VAD's estimate (which we're trying to improve).
async function clip(c: Case) {
	const samples: number[] = Array(6400).fill(0);
	const cues: number[] = [];
	for (const phrase of c.words.split("|")) {
		const name = `${tmp}/${Bun.hash([c.voice, c.rate, phrase].join())}`, file = Bun.file(name + ".pcm");
		if (!await file.exists()) {
			const run = (args: string[]) => {
				const r = Bun.spawnSync(args, { stderr: "inherit" });
				if (r.exitCode) throw Error(`Failed: ${args[0]}`);
				return r.stdout;
			};
			const aiff = run(["ssh", process.env.RIFF_MAC_HOST ?? "localhost", `mkdir -p ${tmp} && say -v '${c.voice}' -r ${c.rate} -o ${name}.aiff '${phrase}' && /bin/dd if=${name}.aiff 2>/dev/null && rm ${name}.aiff`]);
			await Bun.write(name + ".aiff", aiff);
			const pcm = run(["ffmpeg", "-loglevel", "error", "-i", name + ".aiff", "-ar", "16000", "-ac", "1", "-f", "s16le", "-"]);
			await Bun.write(file, pcm);
		}
		const p = new Int16Array(await Bun.file(name + ".pcm").arrayBuffer()), audible = (s: number) => Math.abs(s) > 100;
		if (!p.some(audible)) throw Error("Silent clip: " + phrase);
		if (samples.length > 6400) {
			cues.push(samples.length / 16);
			samples.push(...Array(c.name === "pause" || c.name === "cancel" ? 14400 : 3200).fill(0));
		}
		for (const s of p.subarray(p.findIndex(audible), p.findLastIndex(audible) + 1)) samples.push(s);
	}
	let rand = 42;
	const end = samples.length / 16, pcm = Int16Array.from(samples.concat(Array(32000).fill(0)), s => {
		rand = rand * 16807 % 2147483647;
		return Math.min(32767, Math.max(-32768, s + (rand / 1073741824 - 1) * (c.noise ?? 0)));
	});
	return { pcm, end, cues };
}

await mkdir(tmp, { recursive: true });
const args = process.argv.slice(2).filter(a => a !== "--record"), clips = [];
for (const c of cases.filter(c => !args.length || args.includes(c.name))) {
	const audio = await clip(c);
	clips.push({ c, ...audio });
	if (process.argv.includes("--record")) console.log(c.name, c.voice, Math.round(audio.end - 400), "ms");
}
if (process.argv.includes("--record")) process.exit();
const root = await mkdtemp(tmp + "/bench-");
process.env.PORT = String(port); process.env.RIFF_PROJECTS = root;
await import("../server/index.ts");
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome" });
const first: number[] = [], settled: number[] = [];
let right = 0, attempts = 0;
try {
	const page = await b.newPage();
	const pointers: string[] = [];
	page.on("websocket", socket => socket.on("framesent", ({ payload }) => {
		if (typeof payload !== "string") return;
		const m = JSON.parse(payload);
		if (m.type === "pointer") pointers.push(m.id);
	}));
	for (const { c, pcm, end, cues } of clips) {
		pointers.length = 0;
		const dir = root + "/" + c.name;
		await mkdir(dir);
		await Bun.write(dir + "/index.html", html); await Bun.write(dir + "/style.css", css);
		// Same project, two clients: drive the mouse in Chrome, stream mic packets on the other socket.
		const ws = new WebSocket(url.replace("http:", "ws:") + "/ws?p=" + c.name, { headers: { origin: url } } as any);
		let idleAt = 0, idle = false, heard = false, ready = false, problem = "", edit = 0, count = 0;
		ws.onmessage = ({ data }) => {
			const m = JSON.parse(String(data));
			if (m.type === "audio") { ready = true; if (!m.ok) problem = m.detail; }
			if (m.type === "problem") problem = m.text;
			if (m.type === "changes") edit ||= Date.now();
			if (m.type === "state") { if (!idle && m.state === "idle") idleAt = Date.now(); idle = m.state === "idle"; heard ||= m.state === "hearing"; }
			if (m.type === "timing") count += m.attempts;
		};
		const wait = async (until: () => boolean) => {
			const limit = Date.now() + 25000;
			while (!until() && Date.now() < limit && !problem) await Bun.sleep(10);
			if (problem || !until()) throw Error(c.name + ": " + (problem || "timed out"));
		};
		await wait(() => ready && idle);
		if (c.seed) {
			ws.send(JSON.stringify({ type: "edit", key: "seed", text: "css h1 { font-size: 80px; }", done: true, label: "Make the heading 80px" }));
		}
		await page.goto(url + "/?p=" + c.name);
		const frame = page.frameLocator("#page");
		await frame.locator("h1").waitFor();
		if (c.pin) await frame.locator(c.pin).click({ force: true });
		if (c.point) await frame.locator(c.point).hover({ force: true });
		await frame.locator("body").evaluate(body => {
			const read = () => {
				const h = body.querySelector("h1")!, buttons = [...body.querySelectorAll("button")];
				const size = (el: Element) => parseFloat(getComputedStyle(el).fontSize);
				return { title: h.textContent, heading: size(h), subtitle: size(body.querySelector("p")!),
					labels: buttons.map(b => b.textContent).join(" "), sizes: buttons.map(size).join(" "),
					corners: buttons.map(b => parseFloat(getComputedStyle(b).borderRadius)).join(" "), gap: parseFloat(getComputedStyle(body.querySelector("nav")!).gap) };
			};
			const sample = (window as any).sample = { current: read(), first: 0, last: 0 };
			const tick = () => {
				const current = read();
				if (JSON.stringify(current) !== JSON.stringify(sample.current)) {
					sample.first ||= Date.now(); sample.last = Date.now(); sample.current = current;
				}
				requestAnimationFrame(tick);
			};
			tick();
		});
		const start = Date.now(), stop = start + end;
		let target = c.then;
		for (let i = 0; i < pcm.length; i += 320) {
			await Bun.sleep(Math.max(0, start + i / 16 - Date.now()));
			ws.send(pcm.subarray(i, i + 320));
			if (target && i / 16 >= cues[0]) {
				await frame.locator(target).hover({ force: true }); cues.shift(); target = c.last;
			}
		}
		await wait(() => idle);
		const done = idleAt;
		await Bun.sleep(450); // let CSS transitions finish; this wait isn't included
		const sample = await frame.locator("body").evaluate(() => (window as any).sample);
		const expected = { ...initial, ...c.want }, change = Object.keys(c.want).length > 0;
		const ok = heard && JSON.stringify(sample.current) === JSON.stringify(expected) && (change || !sample.first);
		const t = (n: number) => Math.round(n - stop);
		if (ok) right++;
		// A flash during "never mind" fails the case; don't reward it with a fast first-change time.
		if (change && sample.first) first.push(t(sample.first));
		const stable = heard ? t(Math.max(done, sample.last)) : undefined;
		if (stable !== undefined) settled.push(stable);
		attempts += count;
		console.log(c.name, ok ? "PASS" : "FAIL", "first", sample.first ? t(sample.first) : "-", "settled", stable ?? "-",
			"changes→frame", edit && sample.first ? sample.first - edit : "-", ok ? "" : { expected, got: sample.current, heard, pointers });
		ws.close();
	}
	const stats = (a: number[]) => {
		if (!a.length) return { n: 0 };
		a.sort((a, b) => a - b);
		return { median: Math.round((a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2), worst: a.at(-1), n: a.length };
	};
	console.log({ right, total: clips.length, attempts, first: stats(first), settled: stats(settled) });
} catch (e) { console.error(e); process.exitCode = 1; }
finally { await b.close(); }
process.exit(process.exitCode);
