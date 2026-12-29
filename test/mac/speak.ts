// Speaks the test commands with Kyutai Pocket TTS (the voice Riff already uses), on the CPU. Clips are kept in ~/.cache/riff/mac-bench.
import { homedir } from "node:os";
import { mkdir } from "node:fs/promises";

const home = homedir() + "/.cache/riff", dir = home + "/mac-bench", LEAD = 6400;
export const VOICES = ["alba", "michael", "anna", "george", "jane", "bill_boerst", "mary", "stuart_bell", "caro_davy", "paul"];
export type Clip = { pcm: Int16Array; end: number; cues: number[] };
let server: Promise<string> | undefined, child: Bun.Subprocess | undefined;

async function start() {
	const bin = [...new Bun.Glob("pocket-tts-*/pocket-tts").scanSync(home)][0];
	if (!bin) throw Error("Open Riff once with its voice on, so Pocket TTS is downloaded.");
	const port = 18487;
	child = Bun.spawn([`${home}/${bin}`, "serve", "--port", String(port)], { stdout: "ignore", stderr: "ignore" });
	for (let i = 0; i < 400; i++) { if (await fetch(`http://localhost:${port}`).then(r => r.ok, () => false)) return `http://localhost:${port}`; await Bun.sleep(50); }
	throw Error("The voice didn't start");
}
export const quiet = () => { child?.kill(); };
process.on("exit", quiet);

async function phrase(voice: string, speed: number, words: string) {
	const path = `${dir}/${Bun.hash([voice, speed, words].join("|")).toString(16)}.pcm`, file = Bun.file(path);
	if (!await file.exists()) {
		await mkdir(dir, { recursive: true });
		const form = new FormData(); form.set("text", words); form.set("voice_url", voice);
		const r = await fetch(await (server ??= start()) + "/tts", { method: "POST", body: form });
		if (!r.ok) throw Error(`The voice failed: ${r.status}`);
		const ff = Bun.spawn(["ffmpeg", "-loglevel", "error", "-i", "-", "-af", `atempo=${speed}`, "-ar", "16000", "-ac", "1", "-f", "s16le", "-"], { stdin: await r.blob(), stderr: "inherit" });
		await Bun.write(path, await new Response(ff.stdout).arrayBuffer());
	}
	const p = new Int16Array(await Bun.file(path).arrayBuffer()), loud = (s: number) => Math.abs(s) > 250;
	if (!p.some(loud)) throw Error("Silent clip: " + words);
	return p.subarray(p.findIndex(loud), p.findLastIndex(loud) + 1);
}

/** `|` splits the command where the pointer moves, so we know exactly when each part was said; `…` is a longer pause.
 *  `end` is the last spoken sample and `cues` the start of each part, in milliseconds. */
export async function speak(words: string, voice: string, speed: number, noise: boolean): Promise<Clip> {
	const out: number[] = Array(LEAD).fill(0), cues: number[] = [];
	for (const [i, part] of words.split("|").entries()) {
		if (i) out.push(...Array(part.startsWith("…") ? 9600 : 1600).fill(0));
		cues.push(out.length / 16);
		for (const s of await phrase(voice, speed, part.replace("…", "").trim())) out.push(s);
	}
	const end = out.length / 16, pcm = Int16Array.from(out.concat(Array(3200).fill(0)));
	if (noise) { // a steady room hum plus someone else talking far away (played backwards, so it has no words)
		const level = (a: ArrayLike<number>) => Math.sqrt(Array.from(a).reduce((t, v) => t + v * v, 0) / a.length);
		const other = (await phrase(voice === "paul" ? "mary" : "paul", 1, "So we drove up there on Saturday and the whole place was closed, can you believe it, and then it started raining.")).toReversed();
		const gain = level(out) / 8 / level(other); let r = 42, hum = 0;
		pcm.forEach((s, i) => { r = r * 16807 % 2147483647; hum = hum * .97 + (r / 1073741824 - 1) * 60; pcm[i] = Math.max(-32768, Math.min(32767, s + other[i % other.length] * gain + hum)); });
	}
	return { pcm, end, cues };
}
