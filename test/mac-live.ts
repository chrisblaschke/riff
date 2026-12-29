// bun test/mac-live.ts [repeats] [--screen] [--interrupt] [--trace]. Real WebSocket, Pocket TTS -> Silero -> Astra;
// synthetic Finder view and 40ms Mac responses. No real controls, files or microphone.
import { speak } from "../server/pocket.ts";
import { apart } from "./apart.ts";

async function synth(words: string) {
	const parts: Uint8Array[] = [];
	for await (const c of speak(words, new AbortController().signal)) parts.push(new Uint8Array(c.buffer, c.byteOffset, c.byteLength));
	const b = Buffer.concat(parts), src = new Int16Array(b.buffer, b.byteOffset, b.byteLength / 2);
	const last = src.findLastIndex(v => Math.abs(v) > 300);
	if (last < 0) throw new Error("Empty synthetic recording");
	const n = Math.ceil((last + 1) / 1.5), data = new Int16Array(6400 + Math.ceil(n / 320) * 320);
	for (let i = 0; i < n; i++) data[6400+i] = src[Math.floor(i * 1.5)];
	return { data, end: 400 + n / 16 };
}

const pictures: object[] = [];
if (process.argv.includes("--screen")) {
	const img = Bun.spawnSync(["convert", "-size", "1280x800", "xc:#ececec", "-fill", "white", "-draw", "rectangle 30,30 1190,740",
		"-fill", "#ccc", "-draw", "roundrectangle 100,100 190,120 5,5", "-font", "DejaVu-Sans", "-pointsize", "14",
		"-fill", "black", "-annotate", "+116+116", "Preview", "-annotate", "+100+166", "Search", "jpeg:-"]);
	if (img.exitCode !== 0) throw new Error("Install ImageMagick for --screen");
	pictures.push({ picture: "p1", display: 1, width: 1280, height: 800, pointerInPicture: [400, 300], jpeg: img.stdout.toString("base64") });
}
const login = "simulation@example.invalid", trace = process.argv.includes("--trace");
const server = Bun.spawn([process.execPath, "server/index.ts"], { env: { ...process.env, PORT: "0", RIFF_USERS: login, ...apart(), RIFF_MAC_TIMING: trace ? "1" : "0" }, stdout: "pipe", stderr: trace ? "inherit" : "ignore" });
try {
	const start = await server.stdout.getReader().read();
	const port = /127\.0\.0\.1:(\d+)/.exec(new TextDecoder().decode(start.value))?.[1];
	if (!port || port === "18470") throw new Error("No isolated server");
	const endpoint = `127.0.0.1:${port}/mac`, headers = { "tailscale-user-login": login };
	for (const h of [{}, { ...headers, origin: "https://example.invalid" }, { "tailscale-user-login": "other@example.invalid" }]) {
		if ((await fetch(`http://${endpoint}`, { headers: h as HeadersInit })).status !== 403) throw new Error("Owner/Origin check failed");
	}
	async function connect() {
		const ws = new WebSocket(`ws://${endpoint}`, { headers } as any);
		await new Promise<void>((ok, no) => { ws.onopen = () => ok(); ws.onerror = () => no(new Error("Upgrade failed")); });
		ws.send(JSON.stringify({ type: "hello", gen: 1, build: "synthetic", displays: [] }));
		return ws;
	}
	const old = await connect(), replaced = Promise.withResolvers<void>(); old.onclose = () => replaced.resolve();
	const ws = await connect();
	await Promise.race([replaced.promise, Bun.sleep(1000).then(() => { throw new Error("Old connection still live"); })]);
	const send = (frame: object) => ws.send(JSON.stringify({ ...frame, gen: 2 }));
	let n = 0;
	const view = () => send({ type: "view", n: ++n, ago: 0, why: "speech", pictures, front: {
		window: { id: 33, app: "Finder", title: "Samples" }, complete: true, count: 2, controls: ['k6 button "Preview" [100,100 90x20]', 'k7 textField "Search" [100,150 140x40]'] } });
	view(); send({ type: "listen", on: true });
	const interrupt = process.argv.includes("--interrupt");
	const trials = interrupt ? [{ clip: await synth("Stop."), expected: /^stop$/ }] : [
		{ clip: await synth("Click the preview button."), expected: /^(click|press)$/ },
		{ clip: await synth("Open Notes and make a new note called Shopping List."), expected: /^(open|switch)$/ },
		{ clip: await synth("Scroll down a little."), expected: /^scroll$/ },
		{ clip: await synth("Stop."), expected: /^stop$/ },
	];
	for (let j = 0; j < (Number(process.argv[2]) || 1); j++) for (const [i, { clip, expected }] of trials.entries()) {
		let first: number | undefined, action = "", done: number | undefined, working = false, steps = 0;
		if (interrupt) {
			// Leave the first action unanswered while the simulated user speaks.
			const active = Promise.withResolvers<void>();
			ws.onmessage = ({ data }) => { if (typeof data === "string" && JSON.parse(data).call?.message === "do") active.resolve(); };
			send({ type: "typed", text: "Open Notes" });
			await Promise.race([active.promise, Bun.sleep(5000).then(() => { throw new Error("No pending action"); })]);
		}
		if (trace) console.log(JSON.stringify({ trial: i+1, repeat: j+1, speechEnd: Math.round(Date.now() + clip.end) }));
		const t = performance.now(), elapsed = () => Math.round(performance.now() - t - clip.end);
		ws.onmessage = ({ data }) => {
			if (typeof data !== "string") return;
			const { type, id, call, state, gen } = JSON.parse(data);
			if (type === "call" && gen !== 2) throw new Error("Wrong Mac generation");
			if (type === "state") {
				if (state === "hearing" || state === "working") working = true;
				if (state === "idle" && working) done = elapsed();
			}
			if (type !== "call" || call.message === "ready") return;
			if (first === undefined) {
				first = elapsed();
				if (trace) console.log(JSON.stringify({ phase: "call", at: Date.now() }));
				const s = call.steps?.[0];
				action = s?.act ?? call.message;
				if ((i === 0 && !interrupt && s?.on !== "k6") || (i === 1 && s?.app !== "Notes") || (i === 2 && !(s?.by?.[1] > 0))) action = "wrong target";
			}
			if (call.message !== "do") return;
			steps += call.steps.length;
			setTimeout(() => {
				send({ type: "reply", id, reply: { status: "done", left: 0, outcomes: call.steps.map((s: any, step: number) => ({ step, act: s.act, status: "done" })) } });
				view();
			}, 40);
		};
		view();
		for (let k = 0; elapsed() < 12000; k++) {
			const frame = k * 320 < clip.data.length ? clip.data.subarray(k*320, (k+1)*320) : new Int16Array(320);
			await Bun.sleep(Math.max(0, t + (k+1) * 20 - performance.now()));
			ws.send(new Uint8Array(frame.buffer, frame.byteOffset, 640));
			if (done !== undefined && elapsed() > 400) break;
		}
		console.log(JSON.stringify({ trial: i+1, repeat: j+1, expectedFirst: expected.test(action), first, done, steps }));
	}
	ws.close();
} finally { server.kill("SIGTERM"); await server.exited; }
process.exit(0); // release the synthetic speaker
