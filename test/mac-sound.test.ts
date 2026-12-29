import { expect, test } from "bun:test";
import { chop } from "../server/mac/chops.ts";
import { measure, sampling, sounding } from "../server/mac/sound.ts";

test("hearing a sound doesn't grant permission to keep a sample", () => {
	for (const words of ["No, no, no!", "Very very very slowly", "That sounds like a good idea.", "What do I sound like?", "Sounds like it", "Sounds like that fixed it", "Hey Riff, like, open the settings", "Riff goes quiet after a while"]) expect(sounding(words)).toBe(false);
	expect(sounding("Hey Riff like this")).not.toBe(true); expect(sounding("Sounds like wah wah wah")).toBe(true);
	for (const words of ["Make a sound like wah wah wah", "Don't sample my voice", "Make the drums go like this"]) expect(sampling(words)).toBe(false);
	expect(sampling("Chop up my voice at this speed")).toBe(true);
});

test("a late transcript doesn't cost the first hit, and the instruction stays out of the cut", () => {
	const pcm = new Int16Array(16 * 3400);
	const tone = (ms: number, hz: number, length: number) => {
		for (let i = 0; i < 16 * length; i++) pcm[ms * 16 + i] = Math.round(10000 * Math.sin(i * hz * Math.PI / 8000) * Math.min(1, i / 300, (length * 16 - i) / 400));
	};
	tone(200, 320, 500);
	for (const ms of [1000, 1500, 2000, 2500]) tone(ms, 170, 300);
	const s = measure(pcm, [{ text: "like", ms: 420 }, { text: "wah", ms: 1510 }])!;
	expect(s.again?.at.length).toBe(4);
	const c = chop(pcm, s, { bpm: 120 });
	expect(c.steps).toEqual([0, 4, 8, 12]);
	expect(c.files[1].data.length).toBe(44 + 48000 * 2 * 2);
	expect(() => chop(pcm, s, { from: 200, to: 700 })).toThrow("instruction");
	expect(() => chop(pcm, { hits: s.hits, from: 0, to: s.hits.length - 1 }, {})).toThrow("demonstrated word");
});
