// Moonshine Base English (MIT). CPU decode of a short command, never
// general dictation. No screen or candidate words are fed to either recognizer.
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdir, rename } from "node:fs/promises";
import * as ort from "onnxruntime-node";

export async function weights(url: string, hash: string) {
	const dir = join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "riff"), path = join(dir, hash + (url.endsWith("json") ? ".json" : ".onnx"));
	if (!await Bun.file(path).exists()) {
		const bytes = new Uint8Array(await (await fetch(url, { signal: AbortSignal.timeout(60000) })).arrayBuffer());
		if (new Bun.CryptoHasher("sha256").update(bytes).digest("hex") !== hash) throw new Error("Bad speech model");
		await mkdir(dir, { recursive: true });
		const tmp = path + "." + process.pid;
		await Bun.write(tmp, bytes);
		await rename(tmp, path);
	}
	return path;
}

export async function moonshine() {
	const repo = "https://huggingface.co/onnx-community/moonshine-base-ONNX/resolve/b1e9b6aae3c3c7298f10c3798393fdf38e8fbbad/";
	const session = async (part: string, hash: string) => ort.InferenceSession.create(await weights(repo + `onnx/${part}_model_quantized.onnx`, hash),
		{ intraOpNumThreads: 1, interOpNumThreads: 1 });
	const [encoder, decoder, tokenizer] = await Promise.all([
		session("encoder", "1dd9ab0a7f987113d30affcba5a068d11c8f90fa0223caa3e491ade431ad9751"),
		session("decoder", "0b02cd62e2e65c2dd41ed04ea55590ea107250d678b0ed5406d89f20d8f27018"),
		weights(repo + "tokenizer.json", "7b913404bdd039af4756783218af4440bc07fb7d6d8258d677e34f95b3ec416f"),
	]);
	const vocab: string[] = [];
	for (const [word, id] of Object.entries<number>((await Bun.file(tokenizer).json()).model.vocab)) vocab[id] = word.replaceAll("▁", " ").toLowerCase();
	return async (pcm: Int16Array, signal: AbortSignal) => {
		const input_values = new ort.Tensor("float32", Float32Array.from(pcm, x => x / 32768), [1, pcm.length]);
		const { last_hidden_state } = await encoder.run({ input_values });
		// Different token boundaries can spell the very same word (e.g.
		// "today" vs "To" + "day"). For one split vote, decode both ways.
		// Reject it unless both complete transcripts agree.
		async function read(ids: bigint[], words: string, split = false): Promise<string | undefined> {
			while (ids.length <= 12) {
				signal.throwIfAborted();
				const input_ids = new ort.Tensor("int64", BigInt64Array.from(ids), [1, ids.length]);
				const { logits } = await decoder.run({ input_ids, encoder_hidden_states: last_hidden_state }, ["logits"]);
				const row = (logits.data as Float32Array).subarray(-32768);
				let top = 0;
				for (let i = 1; i < row.length; i++) if (row[i] > row[top]) top = i;
				const piece = vocab[top], ending = top === 2 || piece === "." || piece === "!";
				if (!ending && (!piece || !/^[a-z ]+$/.test(piece))) return;
				let mass = 0, winner = 0, next = 0;
				for (let i = 0; i < row.length; i++) {
					const p = Math.exp(row[i] - row[top]);
					mass += p;
					if (vocab[i] === piece || (ending && (i === 2 || vocab[i] === "." || vocab[i] === "!"))) winner += p;
					else if (row[i] > row[next]) next = i;
				}
				if (winner / mass < .75) {
					if (split || ending || !vocab[next] || !/^[a-z ]+$/.test(vocab[next]) ||
						(winner + Math.exp(row[next] - row[top])) / mass < .75) return;
					const a = await read([...ids, BigInt(top)], words + piece, true);
					if (a && a === await read([...ids, BigInt(next)], words + vocab[next], true)) return a;
					return;
				}
				if (top === 2) return words.trim().replace(/[.!]$/, "");
				words += piece; ids.push(BigInt(top));
			}
		}
		return read([1n], ""); // BOS
	};
}
