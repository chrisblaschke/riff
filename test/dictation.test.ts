import { expect, test } from "bun:test";
import { dictate } from "../server/mac/dictation.ts";

test("hold-to-type gets only the audio, and even a spoken instruction returns single-line text without control keys", async () => {
	const signal = new AbortController().signal;
	const clip = Buffer.alloc(6400);
	let calls = 0;
	const write = (pcm: Buffer) => dictate(pcm.toString("base64"), signal, async input => {
		calls++;
		expect(input.parts.map(p => p.type)).toEqual(["input_audio"]);
		expect(input).not.toHaveProperty("tools");
		return { text: JSON.stringify({ text: "Send it\r\nnow\tplease\u2028today\u0000" }), first: 1, total: 1, tier: "", usage: {} };
	});
	expect(await write(clip)).toBe("");
	clip.writeInt16LE(2000);
	expect(await write(clip.subarray(0, 6399))).toBe("");
	expect(await write(clip)).toBe("Send it now please today");
	expect(calls).toBe(1);
});
