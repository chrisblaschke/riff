import { expect, test } from "bun:test";
import { chop } from "../server/mac/chops.ts";
import { cued, describe, measure, sampling, sounding } from "../server/mac/sound.ts";

test("hearing a sound doesn't grant permission to keep a sample", () => {
	for (const words of ["No, no, no!", "Very very very slowly", "That sounds like a good idea.", "What do I sound like?", "Sounds like it", "Sounds like that fixed it", "Hey Riff, like, open the settings", "Riff goes quiet after a while"]) expect(sounding(words)).toBe(false);
	for (const words of ["Fix the sound, I don't like it", "Mute the sound if you'd like", "Choose a melody I like", "Send feedback on the sound, I don't like it"]) {
		expect(sounding(words)).toBe(false); expect(cued(words)).toBe(false);
	}
	expect(cued("Add a rhythm to this track that's like")).toBe(true);
	expect(sounding("Hey Riff like this")).not.toBe(true); expect(sounding("Sounds like wah wah wah")).toBe(true);
	for (const words of ["Make a sound like wah wah wah", "Don't sample my voice", "Make the drums go like this"]) expect(sampling(words)).toBe(false);
	expect(sampling("Chop up my voice at this speed")).toBe(true);
});

test("unequal pickups stay on their repeating grid between speech and louder playback", () => {
	const pcm = new Int16Array(16 * 14500);
	const tone = (ms: number, hz: number, length: number, level: number) => {
		for (let i = 0; i < 16 * length; i++) pcm[ms * 16 + i] += level * Math.sin(i * hz * Math.PI / 8000) * Math.min(1, i / 100, (length * 16 - i) / 230);
	};
	tone(80, 330, 350, 11000); tone(500, 95, 870, 14500); tone(7000, 270, 330, 6900);
	for (let i = 0; i < 12; i++) tone(8400 + i * 180, 91, 120, 14000);
	const steps = [0, 14, 28].flatMap(bar => [0, 3, 8, 10].map(k => k + bar));
	for (const [i, step] of steps.entries()) tone(1600 + step * 125, i % 2 ? 220 : 165, i % 2 ? 120 : 80, i % 2 ? 11000 : 3800);
	const s = measure(pcm)!, own = s.hits.slice(s.from, s.to + 1);
	expect(s.again?.at).toHaveLength(3); expect(own).toHaveLength(steps.length);
	for (const [i, h] of own.entries()) {
		expect(Math.abs(h.at - 1600 - steps[i] * 125)).toBeLessThan(15);
		expect(Math.abs(h.to - h.at - (i % 2 ? 120 : 80))).toBeLessThan(20);
		if (i % 2) expect(h.db - own[i - 1].db).toBeGreaterThan(6);
	}
	expect(describe(s, 132)).toContain(steps.join(", "));
	expect(chop(pcm, s, { bpm: 132 }).steps).toEqual([0, 14, 28]);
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
