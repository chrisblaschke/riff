import { spelling } from "./names.ts";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export type Word = { text: string; ms: number };
/** final means flushed, not permission to act. ended is turn-1-mini's
 * score assuming this dip holds. Use Take.final and heed Take.signal. */
export type Hearing = { text: string; words: Word[]; final: boolean; ended?: number };

type Receive = (h?: Hearing) => void;
let worker: ReturnType<typeof start> | undefined, retry = 0, serial = 0;
let listeners = 0;

// One private pipe, no port and no shared audio files. Never wait for startup
// on the audio path. A dead or stuck recognizer loses only this optimization.
function start(python: string) {
	const proc = spawn(python, ["-Bu", import.meta.dir + "/listen.py"], {
		stdio: ["pipe", "pipe", "inherit"],
		env: { ...process.env, HF_HUB_OFFLINE: "1", HF_HUB_DISABLE_PROGRESS_BARS: "1" },
	});
	const ready = Promise.withResolvers<void>(), streams = new Map<number, Receive>();
	const timer = setTimeout(stop, 45_000);
	const service = { ready: ready.promise, warm: false, streams, send(id: number, op: string, pcm?: Int16Array) {
		if (worker !== service) return;
		const data = pcm && Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64");
		if (proc.stdin.writableLength > 1024 * 1024) return stop();
		try { proc.stdin.write(JSON.stringify([id, op, data]) + "\n"); } catch { stop(); }
	}, stop };
	function stop() {
		if (worker !== service) return;
		worker = undefined;
		// Often the GPU is only full for now. Keep trying, so he never has to wait for it to load.
		if (listeners) { const wait = service.warm ? 10_000 : 60_000; retry = Date.now() + wait; setTimeout(() => { if (listeners) void warmEars(); }, wait + 50).unref(); }
		clearTimeout(timer); proc.kill("SIGKILL"); ready.resolve();
		for (const receive of streams.values()) receive();
		streams.clear();
		if (listeners) console.warn("ears unavailable; using audio");
	}
	proc.on("error", stop).on("exit", stop);
	proc.stdin.on("error", stop); proc.stdout.on("error", stop);
	createInterface({ input: proc.stdout }).on("error", stop).on("line", line => {
		if (worker !== service) return;
		if (line === "ready") { clearTimeout(timer); service.warm = true; ready.resolve(); return; }
		try {
			const { id, ...h } = JSON.parse(line);
			streams.get(id)?.(h);
		} catch { stop(); }
	});
	return service;
}

export const earsWarm = () => !!worker?.warm;
export async function warmEars(): Promise<void> {
	const python = process.env.RIFF_EARS;
	if (!python || python === "0" || Date.now() < retry) return;
	try { await (worker ??= start(python)).ready; }
	catch { retry = Date.now() + 10_000; }
}

/** Once loaded it stays, even while his Mac sleeps: other work can fill the GPU meanwhile, and without it every request takes a second longer. */
export function listening() {
	listeners++;
	void warmEars();
	return () => { listeners--; };
}

/** One continuous utterance, including any pauses that Mic joins. */
export function hear(start: number, onWords: (h: Hearing) => void, names?: () => string[]) {
	if (!worker?.warm) { void warmEars(); return; }
	const service = worker, id = ++serial;
	let spell: ReturnType<typeof spelling> | undefined;
	let sent = start, pending: Receive[] = [], closed = false;
	function close() {
		if (closed) return;
		closed = true; service.streams.delete(id); service.send(id, "close");
		for (const finish of pending) finish();
		pending = [];
	}
	service.streams.set(id, h => {
		if (!h) return close();
		for (const word of h.words) word.ms += start / 16;
		if (names && h.text) (spell ??= spelling(names()))(h);
		if (h.final) pending.shift()?.(h);
		else if (!pending.length && h.text) onWords(h);
	});
	return { close, push(pcm: Int16Array, origin: number, at: number, dip?: AbortSignal) {
		if (closed || (!dip && at - sent < 5 * 512)) return;
		const chunk = pcm.subarray(sent - origin, at - origin);
		sent = at;
		if (!dip) { service.send(id, "audio", chunk); return; }
		const { promise, resolve } = Promise.withResolvers<Hearing | undefined>();
		// Don't hold the audio path past the normal dip-to-close interval.
		// Give a slow worker longer to recover before declaring it wedged.
		let expired = false;
		const cancel = () => { expired = true; resolve(undefined); };
		dip.addEventListener("abort", cancel, { once: true });
		const deadline = setTimeout(cancel, 160), watchdog = setTimeout(service.stop, 500);
		pending.push(h => {
			clearTimeout(deadline); clearTimeout(watchdog);
			dip.removeEventListener("abort", cancel);
			if (expired || dip.aborted || !h?.text) return resolve(undefined);
			resolve(h); onWords(h);
		});
		service.send(id, "dip", chunk);
		return promise;
	} };
}
