// His own voice as samples: one clean chop and a loop of it at his speed, as files on his Mac he can see, keep and drag into anything.
import { homedir } from "node:os";
import { cut, lay, placed, wav, type Sound } from "./sound.ts";
import { MAC, quoted } from "./warm.ts";
import { NO_MAC } from "../owner.ts";

export type Wanted = { name?: string; /** What to cut, in ms of the recording. Without it, the clearest of the repeats. */ from?: number; to?: number; /** The song's tempo, when it has one. */ bpm?: number; /** Sixteenths to put them on instead of his own. */ steps?: number[]; show?: boolean };
const FOLDER = process.env.RIFF_SOUNDS || "Music/Riff"; // from his home folder
const near = (t: number, marks: number[]) => { const m = marks.reduce((a, b) => Math.abs(b - t) < Math.abs(a - t) ? b : a, marks[0] ?? t); return Math.abs(m - t) <= 90 ? m : t; };

/** The files for what he wants, and what's in them. Nothing is written here. */
export function chop(pcm: Int16Array, s: Sound, w: Wanted) {
	const { again, hits, grid } = s, own = hits.slice(s.from, s.to + 1), units = again ? again.from.map((from, i) => ({ from, to: again.to[i], at: again.at[i] })) : own;
	const pick = again ? units[again.best] : { from: own[0].from, to: own.at(-1)!.to, at: own[0].at };
	// Never fall back to saving the whole request when we couldn't separate the demonstration.
	if (!again && !s.from && (w.from === undefined || w.to === undefined)) throw new Error("choose just the demonstrated word by its start and end in ms");
	// Only near what was measured, so a rounded number doesn't cut into a word.
	const from = w.from === undefined ? pick.from : near(w.from, [...units, ...hits].map(u => u.from)), to = w.to === undefined ? pick.to : near(w.to, [...units, ...hits].map(u => u.to));
	if (!(to - from >= 30) || from < 0 || to > pcm.length / 16 + 50) throw new Error("from and to must be ms in the recording, at least 30 apart");
	if (from < units[0].from - 40 || to > units.at(-1)!.to + 40 || !again && !s.from && from <= own[0].from && to >= own.at(-1)!.to)
		throw new Error("choose a cut inside the demonstration only, not the instruction");
	if (w.bpm !== undefined && !(w.bpm >= 40 && w.bpm <= 300)) throw new Error("bpm goes from 40 to 300");
	const steps = w.steps?.length ? [...new Set(w.steps.map(Number))].filter(k => Number.isFinite(k) && k >= 0 && k < 256).sort((a, b) => a - b) : undefined; if (w.steps?.length && !steps!.length) throw new Error("steps are sixteenths, from 0 to 255");
	const chopped = cut(pcm, from, to), first = hits.find(h => h.at >= from - 5 && h.at < to), lead = Math.min(80, Math.max(0, (first?.at ?? from) - from));
	const land = units.map(u => u.at), bpm = Math.round((w.bpm ?? grid?.bpm ?? 120) * 100) / 100, step = 15_000 / bpm;
	// A rhythm chop contains a whole phrase. Trigger it once per cycle on the fitted grid,
	// not at independently rounded offsets that drift across bars.
	const on = steps ?? (s.cycle && grid ? units.map((_, i) => grid.steps[i * s.cycle!]) : placed(land, bpm).steps);
	// The sampler gets the nearest steps. The ready-to-drop loop keeps his actual timing, including swing.
	const at = steps ? steps.map(k => k * step) : land.map(t => t - land[0]);
	const bars = Math.max(1, Math.ceil((at.at(-1)! + Math.min(chopped.length / 16, again?.gap ?? Infinity) - 10) / (16 * step)));
	const loop = lay([chopped], at, bars * 16 * step);
	const name = (w.name ?? "Chop").normalize("NFKD").replace(/[^\w &'+-]/g, "").replace(/\s+/g, " ").trim().slice(0, 40) || "Chop", speed = `${Number(bpm.toFixed(1))} BPM`;
	return { folder: `${name} ${speed}`, files: [{ name: `${name}.wav`, data: wav(chopped) }, { name: `${name} loop ${speed}.wav`, data: wav(loop) }], steps: on, bars, bpm, ms: Math.round(chopped.length / 16), lead: Math.round(lead) };
}

/** Puts them in a folder of their own under Music, never over an earlier one, and shows it in Finder if asked. Returns its path. */
export async function save(folder: string, files: { name: string; data: Uint8Array }[], show: boolean, signal?: AbortSignal): Promise<string> {
	if (!MAC && !process.env.RIFF_SOUNDS) throw new Error(NO_MAC);
	signal?.throwIfAborted();
	const script = `import base64, json, os, subprocess, sys
q = json.load(sys.stdin); top = os.path.join(os.path.expanduser("~"), q["top"]); os.makedirs(top, exist_ok=True)
n = 1
while True:
	path = os.path.join(top, q["folder"] + (f" {n}" if n > 1 else ""))
	try: os.mkdir(path, 0o700); break
	except FileExistsError: n += 1
for f in q["files"]:
	with open(os.path.join(path, f["name"]), "xb") as o: o.write(base64.b64decode(f["data"]))
if q["show"] and sys.platform == "darwin" and not q["local"]: subprocess.run(["open", path])
print(path)`;
	const p = Bun.spawn(MAC ? ["ssh", "-o", "ConnectTimeout=5", "-o", "BatchMode=yes", MAC, `/usr/bin/python3 -c ${quoted(script)}`] : ["python3", "-c", script],
		{ stdin: new Blob([JSON.stringify({ top: FOLDER, folder, show, local: !MAC, files: files.map(f => ({ name: f.name, data: Buffer.from(f.data).toString("base64") })) })]), stdout: "pipe", stderr: "pipe", cwd: homedir() });
	const kill = () => p.kill(); signal?.addEventListener("abort", kill, { once: true });
	try {
		const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]); signal?.throwIfAborted();
		if (code || !out.trim()) throw new Error(err.trim().split("\n").at(-1)?.slice(0, 200) || "the files couldn't be saved");
		return out.trim();
	} finally { signal?.removeEventListener("abort", kill); }
}
