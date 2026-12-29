// Whether a voice is his, in about 20 ms on one CPU thread. CAM++ from 3D-Speaker (Apache-2.0), 28 MB, through sherpa-onnx's export.
// It only ever slows things down: a voice that doesn't match waits for Astra's own listen before anything is done.
import * as ort from "onnxruntime-node";
import { weights } from "./moonshine.ts";

const FRAME = 400, HOP = 160, FFT = 512, BINS = 80;
const mel = (f: number) => 1127 * Math.log(1 + f / 700);
const window = Float64Array.from({ length: FRAME }, (_, i) => (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FRAME - 1))) ** 0.85);
const banks = (() => {
	const low = mel(20), step = (mel(7600) - low) / (BINS + 1);
	return Array.from({ length: BINS }, (_, b) => Float64Array.from({ length: FFT / 2 }, (_, k) => { const m = (mel(k * 16000 / FFT) - low) / step - b; return m > 0 && m < 2 ? m <= 1 ? m : 2 - m : 0; }));
})();
function power(x: Float64Array) {
	const re = x, im = new Float64Array(FFT);
	for (let i = 1, j = 0; i < FFT; i++) { let bit = FFT >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) [re[i], re[j]] = [re[j], re[i]]; }
	for (let n = 2; n <= FFT; n <<= 1) for (let i = 0, a = -2 * Math.PI / n; i < FFT; i += n) for (let k = 0; k < n / 2; k++) {
		const c = Math.cos(a * k), s = Math.sin(a * k), p = i + k, q = p + n / 2, r = re[q] * c - im[q] * s, t = re[q] * s + im[q] * c;
		re[q] = re[p] - r; im[q] = im[p] - t; re[p] += r; im[p] += t;
	}
	return Float64Array.from({ length: FFT / 2 }, (_, k) => re[k] ** 2 + im[k] ** 2);
}
/** Kaldi's log mel filter banks with the clip's own average taken off, as the model was trained. */
export function features(pcm: Int16Array) {
	const frames = Math.floor((pcm.length + HOP / 2) / HOP), out = new Float32Array(frames * BINS), at = (i: number) => { while (i < 0 || i >= pcm.length) i = i < 0 ? -i - 1 : 2 * pcm.length - 1 - i; return pcm[i] / 32768; };
	for (let f = 0; f < frames; f++) {
		const x = new Float64Array(FFT), from = f * HOP + HOP / 2 - FRAME / 2; let mean = 0;
		for (let i = 0; i < FRAME; i++) mean += x[i] = at(from + i);
		mean /= FRAME; for (let i = 0; i < FRAME; i++) x[i] -= mean;
		for (let i = FRAME - 1; i >= 0; i--) x[i] = (x[i] - 0.97 * x[Math.max(0, i - 1)]) * window[i];
		const p = power(x);
		for (let b = 0; b < BINS; b++) { let e = 0; const w = banks[b]; for (let k = 0; k < w.length; k++) e += p[k] * w[k]; out[f * BINS + b] = Math.log(Math.max(e, 1.1920929e-7)); }
	}
	for (let b = 0; b < BINS; b++) { let m = 0; for (let f = 0; f < frames; f++) m += out[f * BINS + b]; m /= frames; for (let f = 0; f < frames; f++) out[f * BINS + b] -= m; }
	return new ort.Tensor("float32", out, [1, frames, BINS]);
}

let model: Promise<void> | undefined, session: ort.InferenceSession | undefined;
export const warmSpeaker = () => model ??= weights("https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx", "98daf9bcf1c8abf3db374fec4c27a5eda7c58705bb3f180d057b085a72a88bb5")
	.then(path => ort.InferenceSession.create(path, { intraOpNumThreads: 1, interOpNumThreads: 1 })).then(s => { session = s; }).catch(e => { model = undefined; throw e; });
export type Voice = Float32Array;
/** Undefined when there's too little to go by, or it isn't loaded yet. */
export async function voice(pcm: Int16Array): Promise<Voice | undefined> {
	if (!session || pcm.length < 1.2 * 16000) return;
	const v = (await session.run({ x: features(pcm.subarray(0, 6 * 16000)) })).embedding.data as Float32Array, n = Math.hypot(...v);
	return v.map(x => x / n);
}
export const likeness = (a: Voice, b: Voice) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
