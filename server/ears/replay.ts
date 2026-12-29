// Offline lab only. No Mac or model login. Writes private JSONL to stdout.
import { loadavg } from "node:os";
import { Mic } from "../mac/mic.ts";
import type { Speech } from "../speech.ts";
import { warmEars, type Hearing } from "./index.ts";

const [dir, set = "bench", jobs = "1", limit = "800"] = process.argv.slice(2);
if (!dir || !process.env.RIFF_EARS || !(+jobs >= 1)) throw Error("Set RIFF_EARS and pass the ears data directory, bench|all|names|real, parallelism, count");
type Clip = { file: string; end: number; bench?: boolean; cohort?: string; spans: { start: number }[] };
const json = (name: string) => Bun.file(dir + "/" + name + ".json").json();
const { names, clips } = await json("names");
const cases: Clip[] = set === "names" ? clips : set === "real" ? await json("turns") : await json("manifest");
const accented = cases.filter(c => c.cohort === "accented");
const list = (set === "real" ? cases.filter(c => c.cohort === "general").flatMap((c, i) => [c, accented[i]]).filter(Boolean)
	: cases.filter(c => set !== "bench" || c.bench)).slice(0, +limit);
const kind = set === "names" ? "names" : set === "real" ? "turns" : "wav";
const speech = { person: () => true, hold() {}, go() {}, resume() {} } as unknown as Speech;
type Dip = { at: number; from: number; to: number; heard?: number; closed?: number; abort?: number; resume?: number };

async function play(c: Clip) {
	const raw = new Int16Array(await Bun.file(`${dir}/${kind}/${c.file}`).arrayBuffer());
	const extra = c.cohort ? 512 : 0, end = c.end ?? c.spans.at(-1)!.start * 1000;
	const pcm = new Int16Array(Math.ceil((extra + end + (c.cohort ? 1300 : 600)) / 20) * 320);
	pcm.set(raw.subarray(0, pcm.length - extra * 16), extra * 16);
	const events: (Hearing & { at: number })[] = [], dips: Dip[] = [], heard: Promise<void>[] = [], fail: string[] = [];
	const now = () => Math.round(performance.now() - t0 - extra);
	const mic = new Mic(speech, gap => {
		if (dips.length) dips.at(-1)!.resume = now();
		return gap <= 12_000;
	}, t => {
		if (t.partial) return;
		const d: Dip = { at: now(), from: t.start - extra, to: t.start + t.audio.length / 16 - extra };
		dips.push(d);
		if (t.words) heard.push(t.words.then(h => { if (h) d.heard = now(); }));
		t.final.then(() => { if (t.closed) d.closed = now(); });
		t.signal.addEventListener("abort", () => d.abort = now());
	}, why => fail.push(why), false, h => events.push({ at: now(), ...h, words: h.words.map(w => ({ ...w, ms: w.ms - extra })) }), () => names);
	const t0 = performance.now();
	for (let i = 0; i < pcm.length && !fail.length; i += 320) {
		const wait = t0 + i / 16 + 20 - performance.now();
		if (wait > 0) await Bun.sleep(wait);
		mic.push(pcm.subarray(i, i + 320));
	}
	while (mic.backlog >= 32 && !fail.length) await Bun.sleep(1);
	await Promise.all(heard);
	mic.close();
	console.log(JSON.stringify({ file: c.file, kind, end, events, dips, fail, load: loadavg()[0] }));
}

await warmEars();
let i = 0;
await Promise.all(Array.from({ length: +jobs }, async () => { while (i < list.length) await play(list[i++]); }));
process.exit();
