// bun test/mac-sound.ts: how exactly server/mac/sound.ts reads sounds made by voice, on clips put together at known times.
// Pocket TTS voices, several speeds, pitched, swung and noisy. No Mac, microphone or model. Clips are kept in ~/.cache/riff/mac-bench.
import { measure, sounding, imitation, describe } from "../server/mac/sound.ts";
import { cases } from "./mac/cases.ts";
import { heldout } from "./mac/heldout.ts";
import { quiet, speak } from "./mac/speak.ts";

/** A phrase on its own, without the silence around it. */
export async function said(words: string, voice = "alba", semitones = 0): Promise<Int16Array> {
	const { pcm, end } = await speak(words, voice, 1, false), own = pcm.slice(6400, Math.round(end * 16));
	if (!semitones) return own;
	const by = 2 ** (semitones / 12), out = new Int16Array(Math.floor(own.length / by)); // shorter too, as a voice going up often is
	for (let i = 0; i < out.length; i++) { const x = i * by, k = Math.floor(x); out[i] = own[k] + ((own[k + 1] ?? 0) - own[k]) * (x - k); }
	return out;
}
/** Seeded, so every run hears the same clips. */
export const random = (seed: number) => () => (seed = seed * 16807 % 2147483647) / 2147483647;
export type Made = { pcm: Int16Array; at: number[]; end: number };
/** `ask` spoken, then the sound at each of `at`, in ms after it begins. A noise level is in dB below the voice. */
export function put(ask: Int16Array, sounds: Int16Array[], at: number[], { gap = 180, noise = 0, seed = 7, after }: { gap?: number; noise?: number; seed?: number; after?: Int16Array } = {}): Made {
	const lead = 300 * 16, zero = lead + ask.length + (ask.length ? gap * 16 : 0), last = sounds[(at.length - 1) % sounds.length], end = zero + Math.round(at.at(-1)! * 16) + last.length;
	const mix = new Float64Array(end + (after ? 250 * 16 + after.length : 0) + 3200), r = random(seed);
	mix.set(ask, lead); if (after) mix.set(after, end + 250 * 16);
	for (const [i, t] of at.entries()) {
		const s = sounds[i % sounds.length], from = zero + Math.round(t * 16), room = at[i + 1] === undefined ? s.length : Math.round((at[i + 1] - t) * 16), n = Math.min(s.length, room), level = .8 + r() * .35;
		for (let k = 0; k < n; k++) mix[from + k] += s[k] * level * Math.min(1, (n - k) / 160);
	}
	if (noise) { const rms = Math.sqrt(mix.reduce((a, b) => a + b * b, 0) / mix.length) * 10 ** (-noise / 20) * Math.sqrt(3); let low = 0; for (let i = 0; i < mix.length; i++) { low = low * .7 + (r() * 2 - 1) * .714; mix[i] += low * rms; } }
	return { pcm: Int16Array.from(mix, v => Math.max(-32768, Math.min(32767, Math.round(v)))), at: at.map(t => zero / 16 + t), end: end / 16 };
}
const mid = (xs: number[], p = .5) => xs.toSorted((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))] ?? NaN;

if (import.meta.main) {
	const trace = process.argv.includes("--trace"), rows: { name: string; count: boolean; error: number[]; bpm: number; steps: boolean; ms: number }[] = [];
	const kinds: [string, string[], number[]][] = [["wah", ["Wah!", "Wah.", "Wah,"], [200, 280, 375, 500, 750]], ["bam", ["Bam!", "Bam.", "Bam,"], [250, 333, 500]], ["word", ["Surprise!", "Surprise.", "Surprise,"], [600, 750, 1000]], ["long word", ["Hallelujah!", "Hallelujah.", "Hallelujah,"], [750, 900]]];
	let seed = 1;
	for (const [kind, takes, gaps] of kinds) for (const voice of ["alba", "paul", "jane"]) {
		const ask = await said("Make a sound like", voice);
		// Three readings of it, so no two in a row are the same recording.
		const plain = await Promise.all(takes.map(t => said(t, voice))), sung = await Promise.all(takes.map((t, i) => said(t, voice, [0, 3, -2][i])));
		for (const gap of gaps) for (const how of ["clean", "noisy", "pitched", "swung"]) {
			const n = kind.includes("word") ? 4 : 6, r = random(++seed), swing = how === "swung" ? .6 : .5;
			const at = Array.from({ length: n }, (_, i) => Math.floor(i / 2) * 2 * gap + (i % 2 ? 2 * gap * swing : 0) + (r() - .5) * 8);
			const sounds = how === "pitched" ? sung : plain, made = put(ask, sounds, at, { noise: how === "noisy" ? 12 : 0, seed });
			// The transcript's word times are only good to a tenth of a second or so.
			const begin = made.at[0] - 180 - ask.length / 16, words = ["Make", "a", "sound", "like", takes[0]].map((text, i) => ({ text, ms: (i < 4 ? begin + i * ask.length / 64 : made.at[0]) + (r() - .5) * 160 }));
			const t = performance.now(), s = measure(made.pcm, words), ms = performance.now() - t;
			const found = s?.again?.at ?? [], count = found.length === n, off = found.map((f, i) => f - made.at[i]), base = mid(off);
			const want = Array.from({ length: n }, (_, i) => i * gap), steps = count && !!s?.grid && s.grid.steps.length === n && s.grid.steps.every((k, i) => Math.abs(k * 15_000 / s.grid!.bpm - want[i] - (i % 2 ? (swing - .5) * 2 * gap : 0)) < gap * .15);
			// Compare pulse rates over complete pairs, so a swung last note doesn't bias the estimate.
			const last = n - 2, rateError = Math.abs((made.at[last] - made.at[0]) / (found[last] - found[0]) - 1) * 100;
			const row = { name: `${kind} ${voice} ${gap} ${how}`, count, error: count ? off.map(o => Math.abs(o - base)) : [], bpm: count ? rateError : NaN, steps, ms };
			rows.push(row); if (trace && (!count || Math.max(...row.error) > 40)) console.log(row.name, "found", found.length, "of", n, found.map((f, i) => Math.round(f - made.at[0])).join(" "), "want", made.at.map(a => Math.round(a - made.at[0])).join(" "));
		}
	}
	const show = (name: string, rs: typeof rows) => { const e = rs.flatMap(r => r.error), b = rs.filter(r => r.count).map(r => r.bpm); console.log(`${name.padEnd(10)} ${rs.filter(r => r.count).length}/${rs.length} counted, relative hit error median ${mid(e).toFixed(1)} p90 ${mid(e, .9).toFixed(1)} ms, pulse rate error median ${mid(b).toFixed(2)}% p90 ${mid(b, .9).toFixed(2)}%, on the right steps ${rs.filter(r => r.steps).length}, took ${mid(rs.map(r => r.ms)).toFixed(0)} ms`); };
	for (const how of ["clean", "noisy", "pitched", "swung"]) show(how, rows.filter(r => r.name.endsWith(how)));
	for (const [kind] of kinds) show(kind, rows.filter(r => r.name.startsWith(kind + " "))); show("all", rows);

	// Every spoken phrase in the repo's own tests, none of which is a sound.
	const plain = [...cases, ...heldout].map(c => c.say.replace(/[|…]/g, " ").replace(/\s+/g, " "));
	const more: string[] = []; for (const f of new Bun.Glob("**/*.ts").scanSync(import.meta.dir)) if (!/sound/.test(f)) for (const m of (await Bun.file(`${import.meta.dir}/${f}`).text()).matchAll(/"((?:[A-Z][^"\\\n]{8,240}))"/g)) if (/ /.test(m[1])) more.push(m[1]);
	const tricky = ["No no no, not that one.", "It's very, very slow.", "Make it like this one.", "Move it over here, like this.", "Make a sound when it's done.", "Chop the end off that title.", "Make the logo go here.", "What does this sound like to you?", "That sounds like a good idea.", "Turn the sound down.", "Set the tempo to 128.", "Add a beat on the second bar.", "It goes in the other folder.", "Something like that would be great.", "Loop the first four bars.", "Go back, go back.", "Scroll down, down, down.", "Wait, wait, wait.", "I feel like it should be bigger.", "Write that I like this a lot.", "Say hello hello to her.", "Yeah yeah yeah, do that.", "Open Boots.", "Ping Sam and say thanks.", "Click the chat button.", "Do the same at this size.", "Play the next song.", "Buy milk, milk chocolate and eggs."];
	const sounds = ["Make a sound like wah, wah, wah.", "make a sound like wah", "Make a sound like", "Do a bass that goes womp womp", "It goes like boom boom chick boom.", "Chop it up at this speed: surprise, surprise, surprise", "surprise surprise surprise surprise", "vocal chops at this speed", "I want the hi-hat like ts ts ts ts", "Make the lead go wow wow wow", "Put in a kick, boom boom boom", "The beat goes boots and cats and boots and cats", "Give me a synth that goes like", "Hey, take it back, take it back, take it back", "Add this rhythm: da da dum da da dum", "I'm humming the melody"];
	const missed = sounds.filter(w => sounding(w) !== true); console.log(`\nSound requests by text alone: ${sounds.length - missed.length} of ${sounds.length}.`, missed.map(w => `${sounding(w)}: ${w}`));
	const all = [...new Set([...tricky, ...plain, ...more])], yes = all.filter(w => sounding(w) === true), maybe = all.filter(w => sounding(w) === "maybe");
	console.log(`\nOrdinary phrases: ${all.length}. Taken for a sound: ${yes.length}. Measured first: ${maybe.length}.`); for (const w of [...yes.map(w => "YES " + w), ...maybe.map(w => "maybe " + w)]) console.log("  ", w.slice(0, 140));
	const t = performance.now(); for (let i = 0; i < 100; i++) for (const w of all) sounding(w); console.log(`Deciding takes ${((performance.now() - t) * 10 / all.length).toFixed(1)} µs a request.`);
	// Those that need measuring, spoken.
	let wrong = 0; for (const w of maybe.slice(0, 40)) { const { pcm } = await speak(w, "paul", 1, false); const s = imitation(pcm, { text: w, words: w.split(" ").map((text, i, a) => ({ text, ms: 400 + i * (pcm.length / 16 - 600) / a.length })) }, 0); if (s) { wrong++; console.log("   MEASURED YES:", w, "\n" + describe(s).split("\n")[1]); } }
	console.log(`After measuring: ${wrong} of ${Math.min(40, maybe.length)} still taken for a sound.`);
	quiet(); process.exit();
}
