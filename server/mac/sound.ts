// A sound he makes rather than says: "make a sound like wah, wah, wah", a beat, a hum, or a word over and over to be chopped up.
// The words decide whether it could be one, so an ordinary request costs nothing. Then the recording is measured here, since a transcript
// tidies repeats away and a model can't place a hit to the millisecond. What the sound means is Astra's to hear.
import type { Hearing, Word } from "../ears/index.ts";

const RATE = 16000, HOP = 160, WIN = 512, BANDS = 24, MS = 10;

/** One hit, in ms from the start of the recording. `at` is where it's felt to land. */
export type Hit = { from: number; to: number; at: number; db: number; /** MIDI notes at the start, middle and end. */ pitch?: [number, number, number]; /** Hz at the start, brightest and end. */ bright: [number, number, number]; said?: string };
export type Grid = { bpm: number; /** Sixteenths from the first hit. */ steps: number[]; /** Mean distance from those steps in ms. */ off: number; swing?: number };
export type Sound = {
	hits: Hit[]; /** The hits that belong to the imitation rather than the request, by index. */ from: number; to: number;
	again?: Again; grid?: Grid; /** Hits per repeat when the rhythm itself repeats. */ cycle?: number;
};

// ---- Is it one?

/** About a sound, so he may have made it even if nothing legible follows. */
const SURE = /\b(?:(?:sounds?|noises?|synth|bass(?:line)?|lead|beat|rhythm|melody|tune|drums?|(?<=\b(?:a|the|my|this|that|guitar|bass|synth) )riff|groove|chorus|hook) (?:that |should |to |which )?(?:(?:sounds?|go(?:es)?|going|is|be) )?(?:kind of |sort of |more |just |a bit )?like|(?:go(?:es)?|going) like|(?:beat|bass(?:line)?|melody|rhythm|tune|drums?|(?<=\b(?:a|the|my|this|that|guitar|bass|synth) )riff|groove|hook|kick|snare|lead) (?:that )?(?:goes|should go|to go)|vocal chops?|beat ?box(?:ing)?|(?:i['’]?m|i['’]ll|let me) (?:humming|hum|singing|sing)|(?:at|in|to|with) (?:this|that|the same) (?:exact )?(?:speed|tempo|rhythm|timing|pace|groove|melody|tune))\b/i;
/** Only a sound when what follows is one. */
const MAYBE = /\b(?:like(?: this| that| so)?|goes|chop(?:s|ped|ping)?|hum(?:med|ming)?|beats?|rhythm|over and over|imitate|mimic|loop(?:ed)?|samples?|sing|say(?:ing)?|do|make|play|add|put)\b/i;
/** These alone are worth measuring the recording for. */
const MEASURE = /\b(?:like (?:this|that|so)|sounds? like|chop(?:s|ped|ping)?(?: (?:it|this|that|me))? ?up|hum(?:med|ming)?|(?:this|that|the) (?:beat|rhythm)|over and over|imitate|mimic)\b/i;
const NOISE = /^(?:(?:w+[aeiou]+h*[mnpw]*|wub+|wob+(?:ble)?|womp|b+[aeiou]+[mnhw]+p?|b+r+[aeiourmp]*|p+s+h*[aeiou]*|sh+[aeiou]*h*|k+sh+|k+[aeiou]?h+|ts+[sk]*|tss*h*|d+[aeiou]+h*|d+[ou]+[nm]+|t+[aeiou]+h*|r+[aeou]+[rwh]+|z+[aeiou]*[pwmr]+|sk+r+[a-z]*|ch+[aeiou]h*|ch+k+a?h*|[aeiou]+h+|hmm+|m+hm*|la+h*|na+h*|pow|pew|bop|boop|beep|bleep|bloop|blip|boots|cats|chick(?:a|en)?|tick|tock|tik|tok|clap|snap|whoosh|swoosh|woosh|vroom|ding|dong|ping|pong|bang|crash|thud|zip|zap|buzz|hiss|honk|quack|moo|meow|woof|growl|squeak|screech))$/i;
/** Said twice in a row in plain talk. */
const DOUBLED = /^(?:no|yes|yeah|yep|ok|okay|very|really|so|way|much|more|far|long|wait|stop|go|right|please|the|a|an|and|that|this|to|it|is|i|you|we|hey|hi|bye|there|now|sorry|well|um+|uh+|in|on|of|for|but|or|down|up|left|out|back|again|over|had|can|could|big|bit|he|she|they|blah|ha|haha|same|undo|next|scroll|same|sure|just|zero|oh|one|two|three|four|five|six|seven|eight|nine|ten|\d+|if|what|my|with|as|at|not)$/i;
const bare = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}'’]/gu, "");

/** The longest run of the same word or two, how often it's said, and where. */
function repeated(words: string[]) {
	let best = { n: 1, at: 0, size: 1 };
	for (let size = 1; size <= 4; size++) for (let at = 0; at + size <= words.length; at++) {
		let n = 1; while (words.slice(at, at + size).every((w, i) => w && w === words[at + n * size + i])) n++;
		if (n > 1 && n * size > best.n * best.size) best = { n, at, size };
	}
	return best;
}
/** No file tool on a plain imitation. Only offer it on an explicit request for a sample. */
export const sampling = (text: string) => /\b(?:(?:chop|sample|use|loop|cut|save|record) (?:up )?(?:my|this) (?:voice|vocal|word|phrase)|(?:chop|sample) me)\b/i.test(text) && !/\b(?:don['’]?t|do not|never|without|no) (?:\w+ ){0,3}(?:chop|sampl|record|use|save|loop|cut)/i.test(text);
const plainTalk = /\b(?:(?:this|that|it) sounds like (?:a|an|the|you|we|they|he|she|i)\b|(?:^|[.!?] )(?:\w+[, ]+)?sounds like (?:an?|the|it|that|this|you|we|they|he|she|i|so|some\w+|no\w*)\b|what (?:do|does|did) .{1,40} sound like\b)/i;
// A destination can come between "sound" and "that's like". Not "I don't like it".
const COMPARISON = /\b(?:sound|beat|rhythm|melody)\b[^.!?]{0,50}\bthat(?:['’]s| is) like\b/i;
/** He's about to make one: what he has said so far stops right where the sound would come. */
export const cued = (text: string) => {
	const last = text.trim().split(/\s+/).slice(-12).join(" "), m = SURE.exec(last) ?? COMPARISON.exec(last);
	return !!m && !plainTalk.test(last) && last.slice(m.index + m[0].length).split(/\s+/).filter(Boolean).length < 2;
};
/** Only alongside a recent vocal example in this same window. */
export const revising = (words: string) => /^\W*(?:(?:no|actually|make (?:it|that|them)|a little|a bit)[, ]+)*(?:(?:shorter|longer|faster|slower|softer|louder|quieter|higher|lower|brighter|darker|punchier|closer together|further apart)\W*$|(?:more like|it (?:should|needs to) (?:be|go|sound))\b)/i.test(words);
/** Whether he may be making a sound, going by the words alone. `true` settles it, `"maybe"` needs the recording to agree. */
export function sounding(text: string): boolean | "maybe" {
	if (text.length > 600 || plainTalk.test(text)) return false;
	const words = text.split(/[\s,.…!?;:]+|(?<=\p{L})[-–—]+(?=\p{L})/u).map(bare).filter(Boolean), run = repeated(words), odd = words.filter(w => NOISE.test(w) && !DOUBLED.test(w)).length;
	const own = words.slice(run.at, run.at + run.size), chant = run.n >= 3 && !own.every(w => DOUBLED.test(w)), noise = run.n >= 2 && own.every(w => NOISE.test(w));
	if (sampling(text) && /\b(?:my voice|me|like this|this word|this phrase)\b/i.test(text)) return true;
	const cue = SURE.test(text) || COMPARISON.test(text);
	if (chant || noise && (run.n > 2 || cue || MAYBE.test(text)) || cue && (odd > 0 || run.n > 1)) return true;
	// "A sound like" with nothing legible after it: what he did there wasn't words.
	if (cue && /\b(?:like(?: this| that| so)?|goes|speed|tempo|rhythm|timing|pace|groove|melody|tune|box(?:ing)?|chops?|humming|hum|singing|sing|it|this|go)\W*$/i.test(text)) return true;
	return odd > 0 && /\b(?:like|goes)\b/i.test(text) || cue || MEASURE.test(text) ? "maybe" : false;
}

// ---- Measuring

const HANN = Float64Array.from({ length: WIN }, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / WIN));
function fft(re: Float64Array, im: Float64Array) {
	const n = re.length;
	for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
	for (let size = 2; size <= n; size <<= 1) {
		const half = size >> 1, turn = -2 * Math.PI / size;
		for (let k = 0; k < half; k++) { const c = Math.cos(turn * k), s = Math.sin(turn * k); for (let i = k; i < n; i += size) { const j = i + half, a = re[j] * c - im[j] * s, b = re[j] * s + im[j] * c; re[j] = re[i] - a; im[j] = im[i] - b; re[i] += a; im[i] += b; } }
	}
}
const mel = (hz: number) => 2595 * Math.log10(1 + hz / 700), hertz = (m: number) => 700 * (10 ** (m / 2595) - 1);
/** Which band each bin of the spectrum belongs to, from 100 Hz up. */
const BAND = Int8Array.from({ length: WIN / 2 }, (_, i) => { const hz = i * RATE / WIN; return hz < 100 ? -1 : Math.min(BANDS - 1, Math.floor((mel(hz) - mel(100)) / (mel(8000) - mel(100)) * BANDS)); });
const median = (xs: number[]) => { const s = xs.toSorted((a, b) => a - b), m = s.length >> 1; return s.length ? s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 : 0; };
const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;

/** Loudness, colour and spectrum every 10 ms. */
function frames(pcm: Int16Array) {
	const n = Math.max(0, Math.ceil(pcm.length / HOP)), db = new Float64Array(n), bright = new Float64Array(n), bands: Float64Array[] = [];
	const re = new Float64Array(WIN), im = new Float64Array(WIN);
	for (let f = 0; f < n; f++) {
		// Centred on its moment, so an attack isn't put early or late.
		for (let i = 0, at = f * HOP - WIN / 2; i < WIN; i++, at++) { re[i] = at >= 0 && at < pcm.length ? pcm[at] / 32768 * HANN[i] : 0; im[i] = 0; }
		fft(re, im);
		const b = new Float64Array(BANDS); let all = 0, sum = 0;
		for (let i = 1; i < WIN / 2; i++) { const p = re[i] ** 2 + im[i] ** 2; if (BAND[i] < 0) continue; b[BAND[i]] += p; all += p; sum += p * i * RATE / WIN; }
		db[f] = 10 * Math.log10(all + 1e-9); bright[f] = all > 1e-7 ? sum / all : 0; bands.push(b.map(p => Math.log(p + 1e-6)));
	}
	return { n, db, bright, bands };
}
/** The note at a moment, or nothing when it's a noise. Normalised autocorrelation over 40 ms, 65 to 1000 Hz. */
function pitchAt(pcm: Int16Array, ms: number): number | undefined {
	const size = 640, from = Math.round(ms * 16) - size / 2, longest = 246;
	if (from < 0 || from + size + longest >= pcm.length) return;
	const scores = new Float64Array(longest + 1); let best = 0, top = 0;
	for (let lag = 15; lag <= longest; lag++) {
		let ab = 0, aa = 1, bb = 1;
		for (let i = 0; i < size; i += 2) { const a = pcm[from + i], b = pcm[from + i + lag]; ab += a * b; aa += a * a; bb += b * b; }
		scores[lag] = ab / Math.sqrt(aa * bb); if (scores[lag] > top) { top = scores[lag]; best = lag; }
	}
	if (top < .6) return;
	// The shortest period that explains it nearly as well, or a low voice comes out an octave down.
	for (let lag = 16; lag < best; lag++) if (scores[lag] > top * .9 && scores[lag] >= scores[lag - 1] && scores[lag] >= scores[lag + 1]) { best = lag; break; }
	const [a, b, c] = [scores[best - 1], scores[best], scores[best + 1] ?? 0], shift = a - 2 * b + c ? (a - c) / (2 * (a - 2 * b + c)) : 0;
	return 69 + 12 * Math.log2(RATE / (best + Math.max(-.5, Math.min(.5, shift))) / 440);
}

type Frames = ReturnType<typeof frames>;
/** Each rise and fall of the voice: a syllable, a drum, one wah. */
function split({ n, db, bands }: Frames): { from: number; peak: number; to: number; at: number }[] {
	const soft = db.map((_, i) => { let s = 0, w = 0; for (let k = -2; k <= 2; k++) if (i + k >= 0 && i + k < n) { const g = 3 - Math.abs(k); s += db[i + k] * g; w += g; } return s / w; });
	const order = [...soft].sort((a, b) => a - b), floor = order[Math.floor(n * .1)] ?? -90, top = order[Math.floor(n * .97)] ?? -90;
	const least = Math.max(floor + 8, top - 28), out: { from: number; peak: number; to: number; at: number }[] = [];
	if (top - floor < 8) return [];
	// Peaks with a real dip between them. Loud neighbours need a deeper one, or a wobble in one vowel counts as two.
	const peaks: number[] = [];
	for (let i = 1, low = 0, high = -1; i < n; i++) {
		if (high < 0) { if (soft[i] < soft[low]) low = i; if (soft[i] >= least && soft[i] - soft[low] >= 3) high = i; continue; }
		if (soft[i] > soft[high]) high = i;
		else if (soft[high] - soft[i] >= 3 || i === n - 1) { peaks.push(high); low = i; high = -1; }
	}
	for (const [k, peak] of peaks.entries()) {
		let from = peak, to = peak;
		const before = peaks[k - 1] ?? 0, after = peaks[k + 1] ?? n - 1;
		let valley = peak; for (let i = peak; i >= before; i--) if (soft[i] < soft[valley]) valley = i;
		for (from = peak; from > valley && soft[from] > least - 6;) from--;
		valley = peak; for (let i = peak; i <= after; i++) if (soft[i] < soft[valley]) valley = i;
		for (to = peak; to < valley && soft[to] > least - 6;) to++;
		// Felt where the spectrum changes fastest on the way up, which is the vowel of a "wah" and the click of a "k".
		let at = from, most = -1;
		for (let i = from + 1; i <= peak; i++) { let flux = 0; const now = bands[i], was = bands[Math.max(0, i - 2)]; for (let b = 0; b < BANDS; b++) flux += Math.max(0, now[b] - was[b]); if (flux > most) { most = flux; at = i; } }
		if (to - from >= 3) out.push({ from, peak, to, at });
	}
	return out;
}
/** The same thing over and over, whether it's one wah or a four-syllable word: where each one starts, lands and ends. */
export type Again = { from: number[]; at: number[]; to: number[]; gap: number; spread: number; like: number; /** The clearest of them. */ best: number };
const STEP = 2, CELL = STEP * MS, SAME = .6;
/** Any stretch that comes back, found by laying it over the rest of the recording with some give in time. Going by syllables alone fails as soon as one is swallowed. */
function repeats(f: Frames, parts: ReturnType<typeof split>, starts: number[]): Again | undefined {
	// The full phrase matcher is quadratic. Long takes still get the individual hit analysis.
	if (f.n > 1200 || parts.length > 96) return;
	const n = Math.floor(f.n / STEP), quiet: boolean[] = [], shape: Float64Array[] = [];
	// Every band against its own quietest moments, so a hum in the room counts for nothing.
	const floor = Float64Array.from({ length: BANDS }, (_, b) => { const xs = f.bands.map(x => x[b]).sort((x, y) => x - y); return Math.min(xs[Math.floor(xs.length * .1)] ?? 0, xs[Math.floor(xs.length * .95)] - 6); });
	const top = f.db.toSorted()[Math.floor(f.n * .97)] ?? 0;
	for (let i = 0; i < n; i++) {
		const v = new Float64Array(BANDS); let loud = -200;
		for (let k = 0; k < STEP; k++) { const x = f.bands[i * STEP + k]; loud = Math.max(loud, f.db[i * STEP + k]); for (let b = 0; b < BANDS; b++) v[b] += Math.log1p(Math.exp(x[b] - floor[b])) / STEP; }
		const m = mean([...v]); let size = 0; for (let b = 0; b < BANDS; b++) { v[b] -= m; size += v[b] ** 2; }
		size = Math.sqrt(size) || 1; for (let b = 0; b < BANDS; b++) v[b] /= size;
		quiet.push(loud < top - 26); shape.push(v);
	}
	const cost = new Float64Array(n * n);
	for (let i = 0; i < n; i++) for (let j = i; j < n; j++) {
		let c = 1; if (quiet[i] && quiet[j]) c = .3; else if (!quiet[i] && !quiet[j]) { let d = 0; const x = shape[i], y = shape[j]; for (let b = 0; b < BANDS; b++) d += x[b] * y[b]; c = 1 - d; }
		cost[i * n + j] = cost[j * n + i] = c;
	}
	const edges = [...new Set(parts.flatMap(p => [Math.floor(p.from / STEP), Math.ceil(p.to / STEP)]))].filter(e => e < n).sort((a, b) => a - b), begins = new Set(parts.map(p => Math.floor(p.from / STEP)));
	let best: { score: number; found: { from: number; to: number; like: number }[] } | undefined;
	for (const a of edges) if (begins.has(a)) {
		const ends = new Set(edges.filter(b => b - a >= 6 && b - a <= 90));
		if (!ends.size) continue;
		const last = Math.max(...ends);
		// How well this stretch fits, ending at each moment, and where that fit began.
		let d0 = new Float64Array(n).fill(Infinity), d1 = Float64Array.from({ length: n }, (_, j) => cost[a * n + j]), s0 = new Int32Array(n), s1 = Int32Array.from({ length: n }, (_, j) => j);
		for (let i = 1; a + i < last; i++) {
			const d2 = new Float64Array(n).fill(Infinity), s2 = new Int32Array(n), row = (a + i) * n, was = (a + i - 1) * n;
			for (let j = 1; j < n; j++) {
				const c = cost[row + j]; let low = d1[j - 1] + c, from = s1[j - 1];
				if (j > 1) { const x = d1[j - 2] + (cost[row + j - 1] + c) / 2 + .05; if (x < low) { low = x; from = s1[j - 2]; } }
				if (i > 1) { const x = d0[j - 1] + cost[was + j] + c + .05; if (x < low) { low = x; from = s0[j - 1]; } }
				d2[j] = low; s2[j] = from;
			}
			d0 = d1; s0 = s1; d1 = d2; s1 = s2;
			const size = i + 1;
			if (!ends.has(a + size)) continue;
			// The best fits that don't overlap, and of those the ones that follow each other.
			const order = Array.from(d1, (d, j) => ({ like: 1 - d / size, from: s1[j], to: j + 1 })).filter(x => x.like > SAME && x.from >= edges[0] - 2).sort((x, y) => y.like - x.like), taken: typeof order = [];
			for (const x of order) if (x.to - x.from >= size * .6 && taken.every(t => (x.to <= t.from + size * .2 || x.from >= t.to - size * .2) && Math.abs(x.from - t.from) >= size * .6)) taken.push(x);
			taken.sort((x, y) => x.from - y.from);
			let run: typeof taken = [];
			const close = () => {
				// One at either end that's a poor likeness is a word of the request that happened to come near.
				for (;;) {
					const likes = run.filter(x => x.from !== a).map(x => x.like), usual = median(likes), poor = (x: typeof run[0]) => x.from !== a && (x.like < usual - Math.max(.05, (1 - usual) * .5) || run.length > 2 && x.like < .7);
					if (run.length > 2 && poor(run[0])) run.shift(); else if (run.length > 2 && poor(run.at(-1)!)) run.pop(); else break;
				}
				// He said "like" and then made it, so nothing before that counts if the rest stands without it.
				const heard = starts.length ? run.filter(x => starts.some(s => x.from * CELL >= s - 200)) : []; if (heard.length > 1) run = heard;
				if (run.length < 2) return;
				const gaps = run.slice(1).map((x, i) => x.from - run[i].from), gap = median(gaps), spread = Math.max(...gaps.map(g => Math.abs(g - gap))) / gap, after = starts.some(s => run[0].from * CELL >= s - 200);
				// Steady, or steadily long and short.
				const uneven = mean([0, 1].flatMap(k => { const own = gaps.filter((_, i) => i % 2 === k), m = median(own); return own.map(g => Math.abs(g - m) / gap); }));
				const like = mean(run.filter(x => x.from !== a).map(x => x.like)), score = (run.length - 1) * (size + 6) * (Math.min(.8, like) - .5) / (1 + 4 * uneven) * (spread < .5 ? 1 : .5) * (after ? 1.6 : 1);
				if (!best || score > best.score) best = { score, found: run };
			};
			for (const x of taken) { if (run.length && (x.from - run.at(-1)!.from) * CELL > Math.max(size * CELL * 2.2, 700)) { close(); run = []; } run.push(x); }
			close();
		}
	}
	if (!best) return;
	// Each one lines up with the first by its attacks, which is finer than the search was.
	const rise = f.bands.map((x, i) => x.map((v, b) => Math.max(0, Math.log1p(Math.exp(v - floor[b])) - Math.log1p(Math.exp(f.bands[Math.max(0, i - 2)][b] - floor[b])))));
	const { found } = best, own = found.reduce((x, y) => y.like > x.like ? y : x), long = Math.min(30, (own.to - own.from) * STEP), zero = own.from * STEP;
	const shift = found.map(x => {
		const fit = (by: number) => { let ab = 0, aa = 1e-6, bb = 1e-6; for (let i = -4; i < long; i++) { const p = rise[zero + i], q = rise[x.from * STEP + by + i]; if (p && q) for (let b = 0; b < BANDS; b++) { ab += p[b] * q[b]; aa += p[b] ** 2; bb += q[b] ** 2; } } return ab / Math.sqrt(aa * bb); };
		let by = 0, top = -1; const reach = Math.min(8, Math.floor((own.to - own.from) * STEP * .3)); for (let k = -reach; k <= reach; k++) { const v = fit(k); if (v > top) { top = v; by = k; } }
		const l = fit(by - 1), r = fit(by + 1), bend = l - 2 * top + r; return x.from * STEP + by + (bend < 0 ? Math.max(-.5, Math.min(.5, (l - r) / (2 * bend))) : 0);
	});
	// A soft consonant against the same one at the end of the previous word ("s…s, s…s")
	// can line up too early. Check against the first strong vowel, keeping the first leading consonant.
	if (shift.length >= 3 && median(shift.slice(1).map((s, i) => s - shift[i])) >= 35) {
		const vowel = shift.map(s => {
			const a = Math.max(0, Math.round(s)), b = Math.min(f.n, a + 32);
			let k = a;
			while (k < b && (f.db[k] < top - 13 || f.bright[k] > 2500)) k++;
			return k < b ? k : NaN;
		});
		const offset = vowel.map((v, i) => v - shift[i]);
		if (offset.every(Number.isFinite) && Math.max(...offset) - Math.min(...offset) > 5 && offset[0] < 18) {
			const gaps = (ts: number[]) => ts.slice(1).map((t, i) => t - ts[i]);
			const spread = (ts: number[]) => Math.max(...gaps(ts)) - Math.min(...gaps(ts));
			if (spread(vowel) < spread(shift) * .35)
				shift.forEach((s, i) => { if (Math.abs(offset[i] - offset[0]) > 3) shift[i] = vowel[i] - offset[0]; });
		}
	}
	// Where it's felt to land: the sharpest rise in its first syllable.
	let land = 0, most = 0; for (let i = -4; i < Math.min(long, 25); i++) { const v = rise[zero + i]?.reduce((p, q) => p + q, 0) ?? 0; if (v > most * 1.15) { most = v; land = i; } }
	const from = shift.map(s => s * MS), at = from.map(t => Math.round(t + land * MS)), gaps = at.slice(1).map((t, i) => t - at[i]), gap = median(gaps);
	const to = found.map((x, i) => Math.min(x.to * CELL + Math.max(0, from[i] - x.from * CELL), from[i + 1] ?? Infinity, f.n * MS));
	return { from: from.map(Math.round), at, to: to.map(Math.round), gap, spread: Math.max(...gaps.map(g => Math.abs(g - gap))) / gap, like: mean(found.filter(x => x !== own).map(x => x.like)), best: found.indexOf(own) };
}

/** The tempo that puts these on sixteenths with the least fuss: whole beats before halves, halves before quarters. */
export function tempo(at: number[]): Grid | undefined {
	if (at.length < 2) return;
	const gaps = at.slice(1).map((t, i) => t - at[i]), short = median(gaps);
	let best: Grid & { cost: number } | undefined;
	for (let bpm = 70; bpm < 180; bpm += .5) {
		let step = 15_000 / bpm, zero = at[0], steps: number[] = [];
		for (let pass = 0; pass < 3; pass++) { // the grid that fits these best, not one hung on the first
			steps = at.map(t => Math.round((t - zero) / step));
			const mk = mean(steps), mt = mean(at), top = steps.reduce((a, k, i) => a + (k - mk) * (at[i] - mt), 0), under = steps.reduce((a, k) => a + (k - mk) ** 2, 0);
			if (!under) break; step = top / under; zero = mt - step * mk;
		}
		const real = 15_000 / step; if (!(real >= 69.5 && real < 180) || new Set(steps).size < at.length) continue;
		const off = mean(at.map((t, i) => Math.abs(t - zero - steps[i] * step)));
		const fine = mean(steps.map(k => k % 4 ? k % 2 ? 1 : .4 : 0));
		const cost = off / short * 10 + fine * .5 + Math.abs(Math.log2(real / 115)) * .35;
		if (!best || cost < best.cost) best = { bpm: real, steps: steps.map(k => k - steps[0]), off, cost };
	}
	if (!best) return;
	// Long, short, long, short: how much of each pair the first takes. Even is 50, a triplet shuffle 67.
	const pairs = gaps.length >= 3 ? Array.from({ length: gaps.length >> 1 }, (_, i) => gaps[2 * i] / (gaps[2 * i] + gaps[2 * i + 1])) : [], swing = pairs.length ? median(pairs) : .5;
	const { cost, ...grid } = best;
	return { ...grid, ...(swing > .53 && swing < .72 && gaps.every((g, i) => Math.abs(g / (gaps[0] + gaps[1]) - (i % 2 ? 1 - swing : swing)) < .05) && { swing: Math.round(swing * 100) }) };
}

/** Percussive phrases. Look for the same attacks, accents and gaps one whole phrase later, not
 * a single pulse. A sustained backing track may have plenty of peaks but very few fresh attacks. */
function rhythm(f: Frames, parts: ReturnType<typeof split>, hits: Hit[], pcm: Int16Array): Sound | undefined {
	const sharp = parts.map(({ at, peak, to }) => {
		const top = f.db[peak];
		if (top - Math.min(...f.db.subarray(Math.max(0, at - 6), at + 1)) < 10) return 0;
		while (peak < to && f.db[peak] > top - 6) peak++;
		return peak - at >= 3 && peak - at <= 20 ? peak : 0;
	});
	// Similarity of level-normalised spectra. Leave single words and simple swing to repeats().
	const shape = (j: number, b: number) => Math.exp((f.bands[j][b] - f.db[j] * Math.LN10 / 10) / 2);
	const similarity = (a: number, b: number) => {
		let d = 0; for (let k = 0; k < BANDS; k++) d += shape(parts[a].peak, k) * shape(parts[b].peak, k);
		return d;
	};
	let best: { start: number; end: number; size: number } | undefined;
	for (let size = 3; size <= 8; size++) {
		let start = 0;
		for (let i = 0; i < parts.length; i++) {
			const p = parts[i], q = parts[i - size];
			if (!sharp[i]) { start = i + 1; continue; }
			if (i - start < size) continue;
			const gap = p.at - q.at;
			if (similarity(i, i - size) < .82 || Math.abs(hits[i].db - hits[i - size].db) > 6 || gap > 450) { start = i - size + 1; continue; }
			if (i - start > size && Math.abs(gap - (parts[i - 1].at - parts[i - size - 1].at)) > 6) start = i - size;
			if (i + 1 - start < 2 * size || best && i - start <= best.end - best.start) continue;
			const gaps = parts.slice(start, start + size).map((x, j) => parts[start + j + 1].at - x.at);
			const short = Math.min(...gaps), long = Math.max(...gaps);
			if (short >= 9 && long > Math.max(short * 1.5, short + 12)) best = { start, end: i, size };
		}
	}
	if (!best) return;
	const { end, size } = best;
	let { start } = best;
	const like = mean(parts.slice(start + size, end + 1).map((_, i) => similarity(start + i, start + i + size)));
	for (let i = start; i <= end; i++) {
		const h = hits[i], notes = [20, 40, 60].map(t => pitchAt(pcm, h.at + t));
		h.from = h.at - MS; h.to = sharp[i] * MS;
		if (notes.every(n => n !== undefined)) h.pitch = [notes[0], notes[1], notes[2]];
	}
	// A pickup masked by playback may have no level rise. Require a treble attack where
	// later cycles predict it; borrow its envelope from a clean repetition, not the backing.
	if (start && (end - start + 2) % size === 0) {
		const next = hits[start + size - 1], expected = Math.round((hits[start].at - (hits[start + size].at - next.at)) / MS);
		const high = (k: number) => f.bands[k].subarray(BANDS * .65).reduce((s, v) => s + Math.exp(v), 0);
		let at = -1, most = high(next.at / MS) * .1;
		for (let j = Math.max(2, expected - 4); j <= Math.min(f.n - 1, expected + 4); j++) {
			const rise = high(j) - 3 * high(j - 2);
			if (rise > most) { at = j * MS; most = rise; }
		}
		if (at > 0 && at < hits[start].from && at >= (hits[start - 2]?.at ?? 0)) hits[--start] = { ...next, at, from: at - MS, to: at + next.to - next.at, said: undefined };
	}
	const own = hits.slice(start, end + 1), times = own.map(h => h.at), units = own.filter((_, i) => i % size === 0 && i + size <= own.length);
	const at = units.map(h => h.at), gaps = at.slice(1).map((t, i) => t - at[i]), gap = median(gaps);
	const again = { at, from: units.map(h => h.from), to: units.map((_, i) => own[(i + 1) * size - 1].to), best: units.length - 1, gap, spread: Math.max(...gaps.map(g => Math.abs(g - gap))) / gap, like };
	// Fold before snapping: a slightly rushed or late hit shouldn't change steps next bar.
	const phase = times.slice(0, size).map((_, j) => median(units.map((u, i) => times[i * size + j] - u.at)));
	const grid = tempo(times.map((_, i) => Math.floor(i / size) * gap + phase[i % size]));
	return { hits, from: start, to: end, again, grid, cycle: size };
}

/** Everything that can be read off the recording. `words` are the ones written down as he spoke, timed from its start. */
export function measure(pcm: Int16Array, words: Word[] = []): Sound | undefined {
	const f = frames(pcm), parts = split(f); if (!parts.length) return;
	const text = words.map(w => bare(w.text)), said = (from: number, to: number) => words.filter((w, i) => w.ms < to - 40 && (words[i + 1]?.ms ?? Infinity) > from + 40).map(w => w.text).join(" ") || undefined;
	const hits = parts.map(({ from, to, at, peak }): Hit => {
		const [a, b] = [from * MS, to * MS], long = b - a, notes = [.3, .55, .85].map(p => pitchAt(pcm, a + long * p)), pitch = notes.filter(p => p !== undefined);
		const middle = f.bright.subarray(at, to + 1), slice = (x: number, y: number) => mean([...f.bright.subarray(Math.round(x), Math.max(Math.round(x) + 1, Math.round(y)))]);
		return { from: a, to: b, at: at * MS, db: f.db[peak], bright: [slice(from + 1, at), Math.max(...middle), slice(to - Math.max(2, (to - at) * .2), to)],
			...(pitch.length > 1 && { pitch: [notes[0] ?? pitch[0], notes[1] ?? pitch[0], notes[2] ?? pitch.at(-1)!] as [number, number, number] }), said: said(a, b) };
	});
	const pattern = rhythm(f, parts, hits, pcm); if (pattern) return pattern;
	// What follows the request: "like", "at this speed", "it goes".
	const plain = text.join(" "), cue = [...plain.matchAll(/\b(?:sounds? like|like (?:this|that|so)|goes(?: like)?|like|(?:this|that|same) (?:speed|tempo|rhythm|melody|tune)|beat ?box|hum|sing) ?/g)].map(m => plain.slice(0, m.index! + m[0].length).trim().split(" ").length);
	// The transcript may start at the second or third wah. Don't discard good audio waiting for that word.
	const starts = cue.map(n => Math.min((words[n]?.ms ?? Infinity) - 100, (words[n - 1]?.ms ?? 0) + 320));
	// A breath after the cue is a firmer boundary than a word timestamp. Keep the instruction out of the search.
	const breaks = parts.filter((p, i) => i && p.from - parts[i - 1].to >= 9 && starts.some(s => p.from * MS >= s - 220 && p.from * MS < s + 680));
	const begin = breaks[0]?.from ?? 0;
	const again = repeats(f, parts.filter(p => p.from >= begin), begin ? [begin * MS] : starts);
	let from = 0, to = hits.length - 1;
	if (again) { const inside = hits.flatMap((h, i) => (h.from + h.to) / 2 > again.from[0] - 20 && (h.from + h.to) / 2 < again.to.at(-1)! + 20 ? [i] : []); from = inside[0] ?? 0; to = inside.at(-1) ?? to; }
	else if (begin) from = parts.findIndex(p => p.from === begin);
	else if (starts.length) { const i = hits.findIndex(h => h.at >= Math.max(...starts.filter(s => hits.some(h => h.at >= s)))); if (i > 0) from = i; }
	const grid = tempo(again ? again.at : hits.slice(from, to + 1).map(h => h.at));
	return { hits, from, to, ...(again && { again }), ...(grid && { grid }) };
}

/** Whether to have Astra listen, and what it can go by. Text first, so a plain request leaves here in microseconds. */
export function imitation(pcm: Int16Array, h: Pick<Hearing, "text" | "words">, start: number, could = sounding(h.text)): Sound | undefined {
	if (!could) return;
	const sound = measure(pcm, h.words.map(w => ({ ...w, ms: w.ms - start }))); if (!sound) return;
	if (could === true) return sound;
	// "Like this" said about something on the screen: only a steady repeat makes it a sound, and not one that was written down as different words.
	const { again } = sound, inside = again ? h.words.filter(w => w.ms - start > again.from[0] - 60 && w.ms - start < again.to.at(-1)! - 40).map(w => bare(w.text)) : [];
	return again && new Set(inside).size < again.at.length * .6 && again.at.length >= 3 && again.spread < .3 && again.like > .8 ? sound : undefined;
}

// ---- Telling Astra

const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
export const note = (p: number) => { const n = Math.round(p), cents = Math.round((p - n) * 100); return NOTES[(n % 12 + 12) % 12] + (Math.floor(n / 12) - 1) + (Math.abs(cents) > 15 ? (cents > 0 ? "+" : "") + cents : ""); };
/** Where hits land in a song that already has a tempo, in sixteenths, and how far off that is. */
export function placed(at: number[], bpm: number): Grid {
	const step = 15_000 / bpm, steps = at.map(t => Math.round((t - at[0]) / step));
	return { bpm, steps, off: mean(at.map((t, i) => Math.abs(t - at[0] - steps[i] * step))) };
}
/** The song's tempo, when the app in front says it by name. */
export function songTempo(controls: unknown) {
	for (const l of Array.isArray(controls) ? controls : []) {
		if (typeof l !== "string" || !/\b(?:tempo|bpm)\b/i.test(l)) continue;
		const n = Number(/ ="(\d{2,3}(?:[.,]\d+)?)\s*(?:bpm)?"/i.exec(l)?.[1]?.replace(",", ".") ?? /"[^"]*?\b(\d{2,3}(?:\.\d+)?) ?bpm\b[^"]*"/i.exec(l)?.[1]);
		if (n >= 40 && n <= 300) return n;
	}
}
export function describe(s: Sound, song?: number): string {
	const { hits, again, grid, cycle } = s, r = Math.round, own = hits.slice(s.from, s.to + 1), at = again?.at ?? own.map(h => h.at), loud = Math.max(...own.map(h => h.db));
	if (cycle && again) {
		const steps = grid?.steps ?? (song && placed(own.map(h => h.at), song).steps);
		return [
			`Vocal rhythm ${own[0].from}-${own.at(-1)!.to} ms: ${own.length} hits, ${cycle} per phrase, ${again.at.length} full phrases. Ignore surrounding speech and playback.`,
			`Onsets from first hit (ms): ${own.map(h => h.at - own[0].at).join(", ")}.`,
			steps && `${grid ? `Fitted tempo ${grid.bpm.toFixed(1)} BPM` : "Nearest steps"}${song ? ` (app currently ${song} BPM)` : ""}, sixteenths from 0: ${steps.join(", ")}.`,
			"Each hit: duration ms, relative level, pitch, brightness Hz (start/brightest/end):",
			...own.map((h, i) => `${i + 1}: ${h.to - h.at} ms ${r(h.db - loud)} dB ${h.pitch?.map(note).join(">") ?? "unclear"} ${h.bright.map(r).join(">")}`),
		].filter(Boolean).join("\n");
	}
	const lines = [
		`Taken for the sound he makes: ${again?.from[0] ?? own[0].from} to ${again?.to.at(-1) ?? own.at(-1)!.to} ms (hits marked *).`,
		again ? `The same thing ${at.length} times: ${at.map((t, i) => `${again.from[i]}-${again.to[i]}`).join(", ")} ms. ${r(again.gap)} ms apart, within ${r(again.spread * 100)}%.` : `Not one thing repeated. The hits land at ${at.join(", ")} ms.`,
		grid ? `His speed: ${grid.bpm.toFixed(1)} BPM, on sixteenths ${grid.steps.join(", ")} counted from 0${grid.swing ? `, swung ${grid.swing}%` : ""} (within ${r(grid.off)} ms).` : ""];
	if (again && grid && own.length > at.length) lines.push(`Every rise in it, which can be a syllable or a drum: sixteenths ${placed([at[0], ...own.map(h => h.at).filter(t => t > at[0] + 30)], song ?? grid.bpm).steps.join(", ")} at ${(song ?? grid.bpm).toFixed(1)} BPM.`);
	if (song && at.length > 1) { const p = placed(at, song); lines.push(`The song is at ${song} BPM. At that tempo the same timing is sixteenths ${p.steps.join(", ")} (within ${r(p.off)} ms).`); }
	lines.push("Hits: number, start-end ms, pitch from start to middle to end, loudness against the loudest, brightness in Hz from start to brightest to end, and the words written down there, if any.",
		...hits.slice(0, 64).map((h, i) => `${i + 1}${i >= s.from && i <= s.to ? "*" : ""} ${h.from}-${h.to} ${h.pitch ? h.pitch.map(note).join(">") : "unpitched"} ${r(h.db - loud)}dB ${h.bright.map(b => r(b / 10) * 10).join(">")}${h.said ? ` "${h.said}"` : ""}`));
	return lines.filter(Boolean).join("\n");
}

/** What goes with the recording when he may be making a sound. Only then, so nothing else has to read it. */
export const GUIDE = `Listen for his demonstration, not speech or speaker bleed. If it's just talk, answer normally.
- His voice is a guide, NOT the instrument. Work visibly with the app's own sounds and controls. No code, external files, voice copy or imports. Only an explicit request to sample his own voice permits chops and importing that cut.
- For a beat, try a built-in pattern with the same gaps, then shape drums and synths: e.g. soft kick, accented snare, hats and bass that fit. Match timbre, pitch motion, filter, envelopes and velocity. Turn note preview off while editing.
- Keep ALL measured onsets, unequal gaps, accents and short durations across bars. Check any stated BPM against the performance. If they disagree preserve his timing and tell him. Don't retime an existing song without permission.
- Check the resulting grid after every burst. Count actual notes and lengths, not events sent. Repair only visible omissions. Play through the app, call playback immediately, stop and compare by ear. Fix mismatches. If unheard say so. Finish briefly; no last:true.`;

// ---- His voice as a sample

const RAMP = 48; // 3 ms
/** One hit or word out of the recording, with nothing of its neighbours, clean edges and an even level. */
export function cut(pcm: Int16Array, from: number, to: number): Int16Array {
	let a = Math.max(0, Math.round(from * 16)), b = Math.min(pcm.length, Math.round(to * 16));
	const quietest = (at: number, by: number) => { let best = at, low = Infinity; for (let i = Math.max(1, at - by); i < Math.min(pcm.length - 1, at + by); i++) { const v = Math.abs(pcm[i]) + Math.abs(pcm[i] - pcm[i - 1]); if (v < low) { low = v; best = i; } } return best; };
	a = Math.max(a, quietest(a, 64)); b = Math.min(b, quietest(b, 160));
	const out = pcm.slice(a, b), peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 1), gain = Math.min(12, 29000 / peak), tail = Math.min(out.length >> 1, RAMP * 5);
	for (let i = 0; i < out.length; i++) out[i] = Math.round(out[i] * gain * Math.min(1, i / RAMP) * Math.min(1, (out.length - 1 - i) / tail));
	return out;
}
/** Chops laid out in time, one voice at a time as a sampler would, each cut short by the next. */
export function lay(chops: Int16Array[], at: number[], ms: number): Int16Array {
	const out = new Int16Array(Math.round(ms * 16));
	for (const [i, t] of at.entries()) {
		const chop = chops[i % chops.length], from = Math.round(t * 16), room = Math.min(out.length, at[i + 1] === undefined ? Infinity : Math.round(at[i + 1] * 16)) - from, n = Math.min(chop.length, room);
		for (let k = 0; k < n; k++) out[from + k] = Math.round(chop[k] * (n < chop.length ? Math.min(1, (n - 1 - k) / RAMP) : 1));
	}
	return out;
}
/** 48 kHz, as samplers expect. */
export function wav(pcm: Int16Array): Uint8Array {
	// Three times over, with a windowed sinc so nothing above his recording's own top is made up.
	const taps = 16, up = new Int16Array(pcm.length * 3);
	const kernel = [0, 1, 2].map(p => Array.from({ length: 2 * taps }, (_, k) => { const x = k - taps + 1 - p / 3; return (x ? Math.sin(Math.PI * x) / (Math.PI * x) : 1) * (.5 + .5 * Math.cos(Math.PI * x / (taps + 1))); }));
	for (let i = 0; i < pcm.length; i++) for (let p = 0; p < 3; p++) { let s = 0; const k = kernel[p]; for (let t = 0; t < k.length; t++) s += (pcm[i + t - taps + 1] ?? 0) * k[t]; up[i * 3 + p] = Math.max(-32768, Math.min(32767, Math.round(s))); }
	const out = new DataView(new ArrayBuffer(44 + up.length * 2)), text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) out.setUint8(at + i, s.charCodeAt(i)); };
	text(0, "RIFF"); out.setUint32(4, 36 + up.length * 2, true); text(8, "WAVEfmt "); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true);
	out.setUint32(24, 48_000, true); out.setUint32(28, 96_000, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true); text(36, "data"); out.setUint32(40, up.length * 2, true);
	for (let i = 0; i < up.length; i++) out.setInt16(44 + i * 2, up[i], true);
	return new Uint8Array(out.buffer);
}
