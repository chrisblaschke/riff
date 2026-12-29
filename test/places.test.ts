// Which model settles a described place: one at a time, and never a second guess.
import { expect, test } from "bun:test";
import { inTurn } from "../server/mac/places.ts";

const run = async (replies: Record<string, [number, string | Error]>, opts = {}) => {
	const asked: string[] = [], got = await inTurn(Object.keys(replies), async m => { asked.push(m); const [ms, r] = replies[m]; await Bun.sleep(ms); if (r instanceof Error) throw r; return r; }, { all: 300, silent: 60, race: false, ...opts }).catch(() => "failed");
	return [got, asked.join()];
};
test("the second model is asked only when the first fails or stays silent, and never overrides an answer", async () => {
	expect(await run({ sol: [10, "none"], terra: [0, "4"] })).toEqual(["none", "sol"]);
	expect(await run({ sol: [10, "2, 3"], terra: [0, "2"] })).toEqual(["2, 3", "sol"]);
	expect(await run({ sol: [5, Error("busy")], terra: [5, "4"] })).toEqual(["4", "sol,terra"]);
	expect(await run({ sol: [250, "1"], terra: [10, "4"] })).toEqual(["4", "sol,terra"]);
	expect(await run({ sol: [5, Error("busy")], terra: [5, Error("busy")] })).toEqual(["failed", "sol,terra"]);
	expect(await run({ sol: [30, "1"], terra: [5, "4"] }, { race: true })).toEqual(["4", "sol,terra"]);
});
