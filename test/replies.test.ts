// The parts of a conversation that could lose work: which edits an answer replaces, and what an interruption drops.
import { expect, test } from "bun:test";
import { parseOps } from "../server/ops.ts";

const RAW = `css h1 { color: red }\nask "Just this, or all?"\noption "Just this"\noption "All"\ncss h1 { color: red }\ninsert @1 after <<<\n<p>x</p>\n>>>\nheard "red"\ncss p { color: blue }\n`;
test("edits under an option belong to it, not to the page", () => {
	const p = parseOps(RAW, true);
	expect(p.ops.length).toBe(2); expect(p.heard).toBe("red"); expect(p.bad).toEqual([]);
	expect(p.ask!.options.map(o => [o.label, o.ops.length])).toEqual([["Just this", 0], ["All", 2]]);
	expect(p.ask!.options[1].raw).toContain("<p>x</p>");
});
test("no early cut of a streaming answer ever puts an option's edits on the page", () => {
	for (let i = 0; i < RAW.length; i++) expect(parseOps(RAW.slice(0, i), false).ops.every(o => o.t === "css")).toBe(true);
});
test("what's said grows as it streams", () => {
	const raw = `say "It's Fraunces. Set at 72."\nheard "what font"\n`;
	let last = "";
	for (let i = 0; i <= raw.length; i++) { const now = parseOps(raw.slice(0, i), false).say ?? ""; expect(now.startsWith(last.trimEnd())).toBe(true); last = now; }
	expect(last).toBe("It's Fraunces. Set at 72.\n");
});
