// Silero speech detection (MIT), 0.1 ms per 32 ms frame on one CPU thread.
import * as ort from "onnxruntime-node";
export const FRAME = 512;
const CONTEXT = 64;
let session: Promise<ort.InferenceSession> | undefined;

export class Vad {
	#state!: ort.Tensor; #context!: Float32Array;
	#rate = new ort.Tensor("int64", BigInt64Array.from([16000n]), []);
	private constructor(readonly model: ort.InferenceSession) { this.reset(); }
	static async create() {
		session ??= ort.InferenceSession.create(import.meta.dir + "/../assets/silero_vad.onnx", { intraOpNumThreads: 1, interOpNumThreads: 1 })
			.catch(error => { session = undefined; throw error; }); // don't poison every later session on a failed load
		return new Vad(await session);
	}
	reset() { this.#state = new ort.Tensor("float32", new Float32Array(256), [2, 1, 128]); this.#context = new Float32Array(CONTEXT); }
	async score(pcm: Int16Array) {
		const x = new Float32Array(CONTEXT + FRAME);
		x.set(this.#context);
		for (let i = 0; i < FRAME; i++) x[CONTEXT + i] = pcm[i] / 32768;
		this.#context = x.slice(FRAME);
		const r = await this.model.run({ input: new ort.Tensor("float32", x, [1, x.length]), state: this.#state, sr: this.#rate });
		this.#state = r.stateN as ort.Tensor;
		return (r.output.data as Float32Array)[0];
	}
}
