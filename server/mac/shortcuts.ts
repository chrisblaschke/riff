// Local recognition can never authorize an approval.
import * as ort from "onnxruntime-node";
import type { Step } from "./plan.ts";
import type { Take } from "./mic.ts";
import { moonshine, weights } from "./moonshine.ts";

// Meta wav2vec2-base-960h (Apache-2.0), Xenova's quantized ONNX export and vocab.
const url = "https://huggingface.co/Xenova/wav2vec2-base-960h/resolve/a19f851b3d42865797e410752b4c570c871e4825/onnx/model_quantized.onnx";
const hash = "cd5040c147381580ed73258143dd8e0c28e800a09e74ee42ee2b3e8cb4d760a3";
const alphabet = "???? etaonihsrdlumwcfgypbvk'xjqz";
let model: ort.InferenceSession | undefined, loading: Promise<void> | undefined;
let transcribe: Awaited<ReturnType<typeof moonshine>> | undefined;
export function warmShortcuts() {
	return loading ??= Promise.all([
		weights(url, hash).then(path => ort.InferenceSession.create(path, { intraOpNumThreads: 1, interOpNumThreads: 1 })).then(m => { model = m; }),
		moonshine().then(read => { transcribe = read; }),
	]).then(() => {}).catch(() => { loading = undefined; console.warn("Some Mac shortcuts unavailable."); });
}

export function shortcut(words: string) {
	const w = words.trim().toLowerCase().replace(/[.!]+$/, "");
	if (/^(stop|cancel|never mind|nevermind|stop now)$/.test(w)) return "stop";
	if (/^(undo|undo that)$/.test(w)) return "undo";
	if (w === "yes" || w === "no") return w;
}

/** Opening an app he has, by its exact name, and scrolling. Partway through a sentence, only an app name followed by "and" is sure to be whole.
 *  Buttons, menus and everything else come from what's there now (list.ts). */
export function quickStep(words: string, partial = false, apps: string[] = []): Step | undefined {
	const w = words.toLowerCase().trim().replace(/[.!]+$/, "");
	const open = opening.exec(w);
	if (open && !!open[3] === partial) {
		const found = apps.filter(a => a.toLowerCase() === open[2]);
		if (found.length === 1) return { act: open[1] === "open" ? "open" : "switch", app: found[0], front: true };
	}
	const scroll = /^scroll (up|down|left|right)( a little| a bit)?$/.exec(w);
	if (!partial && scroll) {
		const d = (scroll[2] ? 180 : 480) * (["up", "left"].includes(scroll[1]) ? -1 : 1);
		return { act: "scroll", by: ["left", "right"].includes(scroll[1]) ? [d, 0] : [0, d] };
	}
}
const opening = /^(open|switch to) ([a-z0-9]+(?: [a-z0-9]+){0,3}?)( and(?: .*)?)?$/;
// A teaching request can only produce a drawing, never an action.
const show = /^show me where (?:the )?([a-z]+(?: [a-z]+)*) button is$/;

async function rough(pcm: Int16Array) {
	if (!model || pcm.length < 4000 || pcm.length > 40000) return;
	const mean = pcm.reduce((a, x) => a + x, 0) / pcm.length;
	const std = Math.sqrt(pcm.reduce((a, x) => a + (x - mean) ** 2, 0) / pcm.length);
	if (std < 30) return;
	const input_values = new ort.Tensor("float32", Float32Array.from(pcm, x => (x - mean) / std), [1, pcm.length]);
	const { logits } = await model.run({ input_values });
	const data = logits.data as Float32Array;
	let prev = 0, words = "";
	for (let i = 0; i < data.length; i += 32) {
		const row = data.subarray(i, i + 32), top = Math.max(...row), id = row.indexOf(top);
		if (id && id !== prev) words += alphabet[id];
		prev = id;
	}
	// The final plosive of a short "stop" can fall outside a VAD dip. Err
	// only on the side of stopping; never do fuzzy matching for an action.
	if (pcm.length < 18000 && /^(sto|stoc|stock|stopp)$/.test(words.trim())) return "stop";
	return words.trim();
}

export async function listenShort(t: Take, prefix?: string) {
	if (t.partial) return rough(t.audio);
	const long = t.audio.length > 32000;
	if (t.audio.length < 4000 || t.audio.length > 40000 || (long && !prefix?.startsWith("show me where "))) return;
	const [words, heard] = await Promise.all([rough(t.audio), transcribe?.(t.audio, t.signal)]);
	if (!words || t.signal.aborted || shortcut(words) === "stop") return words;
	if (heard && words.split(" ").length > heard.split(" ").length) return;
	if (words.startsWith("show me where ")) {
		if (!transcribe || !heard || !show.test(heard) || /\b(not|no|never|don't|instead|actually|stop|cancel)\b/.test(words)) return "show me where";
		await t.final;
		t.signal.throwIfAborted();
		if (t.complete && await transcribe(t.complete, t.signal) === heard) return heard;
		return "show me where";
	}
	if (long) return;
	// Keep teaching, corrections and approval answers out of the shortcut
	// path. A phonetic near-match never supplies words or chooses a target.
	if (/\b(don't|not|no|never|cancel|stop|actually|instead|show|where|how|why|said|i)\b/.test(words) || shortcut(words) === "yes") return words;
	if (!transcribe || !heard || shortcut(heard) === "stop") return heard;
	// The CTC recognizer often runs the verb and article together.
	// It can veto an inconsistent verb, never supply the target.
	if (/^(click|press) /.test(heard) && !words.startsWith(heard.split(" ")[0])) {
		// CTC is sensitive to where its 20ms stride lands. Check the
		// whole command half a stride later, without trimming a sample.
		const shifted = new Int16Array(t.audio.length + 160);
		shifted.set(t.audio, 160);
		const check = await rough(shifted);
		if (!check?.startsWith(heard.split(" ")[0]) || check.split(" ").length > heard.split(" ").length ||
			/\b(don't|not|no|never|cancel|stop|actually|instead|show|where|how|why|said|i)\b/.test(check)) return;
	}
	if (!quickStep(heard) && !opening.test(heard) && !/^(click|press) /.test(heard) && shortcut(heard) !== "undo") return;
	// A direction, app or undo must not contradict the first recognizer.
	if (shortcut(heard) === "undo" && shortcut(words) !== "undo") return;
	if ((quickStep(words) || opening.test(words)) && words !== heard) return;
	if (heard.startsWith("scroll ") && /\b(up|down|left|right)\b/.exec(words)?.[1] !== heard.split(" ")[1]) return;
	await t.final;
	t.signal.throwIfAborted();
	if (t.complete && await transcribe(t.complete, t.signal) === heard) return heard;
}
