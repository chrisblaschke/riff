import { expect, test } from "bun:test";
import { read, readAir, type Pt } from "../client/editor/gesture.ts";

const path = (n: number, ms: number, at: (k: number) => [number, number]): Pt[] => Array.from({ length: n + 1 }, (_, i) => { const [x, y] = at(i / n); return { x, y, t: ms * i / n }; });
const circle = path(90, 900, k => [500 + 160 * Math.cos(k * 6.4), 300 + 70 * Math.sin(k * 6.4)]);
const scribble = path(90, 900, k => [500 + 150 * Math.sin(k * 26), 300 + 50 * k]);

test("strokes read as what they look like", () => {
	expect(read(circle).kind).toBe("loop"); expect(read(scribble).kind).toBe("scribble");
	expect(read(path(40, 500, k => [100 + 400 * k, 300 + 6 * k])).kind).toBe("line");
	expect(read(path(40, 500, k => [100 + 400 * k, 300 + 260 * k])).kind).toBe("box");
});
test("just moving the mouse is never a gesture", () => {
	expect(readAir(circle)?.shape.kind).toBe("loop"); expect(readAir(scribble)?.shape.kind).toBe("scribble");
	// Out to three things and back to the first, slowing down at each: the closest ordinary travel comes to a circle.
	const stops: [number, number][] = [[300, 300], [700, 250], [760, 520], [340, 540], [300, 300]], trail: Pt[] = [];
	stops.slice(1).forEach((to, leg) => { for (let i = 0; i <= 50; i++) { const k = i / 50, e = k * k * k * (10 - 15 * k + 6 * k * k), from = stops[leg]; trail.push({ x: from[0] + (to[0] - from[0]) * e, y: from[1] + (to[1] - from[1]) * e, t: leg * 500 + k * 500 }); } });
	for (let i = 2; i <= trail.length; i++) expect(readAir(trail.slice(0, i))).toBeUndefined();
});
