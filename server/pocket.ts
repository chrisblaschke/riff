// Riff's voice: Kyutai Pocket TTS, a small model that runs on the CPU and streams. One 25 MB program, no Python.
// About 40 ms to the first audio once running and 0.3 s to start, so it only runs while someone has Riff open.
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chmod, mkdir, rename, rm } from "node:fs/promises";

const RELEASE = "https://github.com/kyutai-labs/pocket-tts/releases/download/v4.0.1/";
const BUILDS: Record<string, [file: string, sha256: string]> = {
	"linux-x64": ["pocket-tts-3.3.0-x86_64-unknown-linux-gnu", "9abff0aa138a804e44052952d8c3bdaae247fb267ca8f4b83fe178897d1a0559"],
	"darwin-arm64": ["pocket-tts-3.3.0-aarch64-apple-darwin", "ee9ca6c7c000ee72c5846e3a8ba01d08f56636d94a614d2259c3f12b8fd69afa"],
};
/** VCTK speaker 361, CC BY 4.0. "george" and "paul" scored as well in a blind listen. */
const NAME = process.env.RIFF_VOICE ?? "eve", LINGER = 10 * 60_000;
export const RATE = 24000;

async function program() {
	const build = BUILDS[`${process.platform}-${process.arch}`];
	if (!build) throw new Error(`no voice for ${process.platform} ${process.arch}`);
	const dir = join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "riff"), bin = join(dir, build[0], "pocket-tts");
	if (await Bun.file(bin).exists()) return bin;
	const data = new Uint8Array(await (await fetch(`${RELEASE}${build[0]}.tar.gz`)).arrayBuffer());
	if (new Bun.CryptoHasher("sha256").update(data).digest("hex") !== build[1]) throw new Error("the downloaded voice doesn't match its checksum");
	const tmp = join(dir, `new-${process.pid}`);
	await mkdir(tmp, { recursive: true });
	await Bun.write(join(tmp, "a.tar.gz"), data);
	if (await Bun.spawn(["tar", "xzf", "a.tar.gz"], { cwd: tmp }).exited) throw new Error("couldn't unpack the voice");
	await chmod(join(tmp, build[0], "pocket-tts"), 0o755);
	await rename(join(tmp, build[0]), join(dir, build[0])).catch(() => {}); // another Riff may have got there first
	await rm(tmp, { recursive: true, force: true });
	return bin;
}

let running: Promise<string> | undefined, child: Bun.Subprocess | undefined, resting: Timer | undefined;
async function start() {
	const bin = await program(), port = await new Promise<number>(ok => { const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() }); const p = s.port!; void s.stop(true).then(() => ok(p)); });
	const me = child = Bun.spawn([bin, "serve", "--host", "127.0.0.1", "--port", String(port)], { stdout: "ignore", stderr: "ignore", cwd: tmpdir() });
	void me.exited.then(() => { if (child === me) child = running = undefined; });
	const url = `http://127.0.0.1:${port}`;
	for (const t0 = Date.now(); ; await Bun.sleep(25)) { // the first start ever also downloads about 220 MB
		if (me.exitCode !== null || Date.now() - t0 > 180_000) { me.kill(); throw new Error("the voice didn't start"); }
		if (await fetch(url).then(r => r.ok, () => false)) break;
	}
	await (await request(url, "Ready.")).arrayBuffer(); // loads the speaker, which takes a second the first time
	return url;
}
process.on("exit", () => child?.kill());

function request(url: string, text: string, signal?: AbortSignal) {
	const form = new FormData();
	form.set("text", text); form.set("voice_url", NAME);
	return fetch(url + "/tts", { method: "POST", body: form, signal });
}

export const wake = () => { clearTimeout(resting); running ??= start().catch(e => { running = undefined; throw e; }); return running; };
export function rest() { clearTimeout(resting); resting = setTimeout(() => { child?.kill(); child = running = undefined; }, LINGER); }

/** How it's written isn't always how it's said. */
const spoken = (s: string) => s.replace(/(\d)\s?px\b/g, "$1 pixels").replace(/(\d)\s?:\s?(\d)\b/g, "$1 to $2").replace(/[“”"*_`]/g, "").replace(/\s+/g, " ").trim();

/** Streams 16-bit mono at `RATE`, without the quarter to half second of silence the model puts at each end. */
export async function* speak(text: string, signal: AbortSignal): AsyncGenerator<Int16Array> {
	const r = await request(await wake(), spoken(text), signal);
	if (!r.ok) throw new Error(`the voice answered ${r.status}`);
	let left = new Uint8Array(0), header = 44, begun = false, quiet: Int16Array[] = [];
	for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
		let bytes = new Uint8Array(left.length + chunk.length);
		bytes.set(left); bytes.set(chunk, left.length);
		if (header) { if (bytes.length < header) { left = bytes; continue; } bytes = bytes.slice(header); header = 0; }
		const whole = bytes.length & ~1;
		left = bytes.slice(whole);
		let pcm = new Int16Array(bytes.slice(0, whole).buffer);
		if (!begun) {
			const from = pcm.findIndex(loud);
			if (from < 0) continue;
			begun = true; pcm = pcm.subarray(Math.max(0, from - EDGE));
		}
		const end = pcm.findLastIndex(loud) + 1;
		if (!end) { quiet.push(pcm); continue; }
		for (const part of quiet) if (part.length) yield part;
		yield pcm.subarray(0, end + EDGE);
		quiet = [pcm.subarray(end + EDGE)]; // dropped if nothing more is said
	}
}
const EDGE = RATE * .03, loud = (v: number) => Math.abs(v) > 300;
