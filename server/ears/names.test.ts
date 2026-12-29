import { expect, test } from "bun:test";
import { spelling } from "./names.ts";

test("duplicate labels don't defeat a sound match or override app spelling", () => {
	const spell = spelling(["Proxyman", "proxyman", "Proxie", "Delite", "CancelX", "T3 Code"]);
	const hear = (text: string) => {
		const h = { text, words: text.split(" ").map((text, i) => ({ text, ms: i * 200 })), final: true };
		spell(h);
		return h;
	};
	expect(hear("Open proxyman.").text).toBe("Open Proxyman.");
	expect(hear("Open proxy men now").words).toEqual([
		{ text: "Open", ms: 0 }, { text: "Proxyman", ms: 200 }, { text: "now", ms: 600 },
	]);
	expect(hear("Open T three code").words.at(-1)).toEqual({ text: "Code", ms: 600 });
	expect(hear("click delete.").text).toBe("click delete.");
	expect(hear("click cancel!").text).toBe("click cancel!");
});
