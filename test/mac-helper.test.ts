// A T3 agent in his Mac's apps: only for his job, what he says comes first, and Stop is the end of it.
import { expect, test } from "bun:test";
import { expand } from "../server/mac/burst.ts";
import { Control } from "../server/mac/control.ts";
import { Helper } from "../server/mac/helper.ts";
import type { Step } from "../server/mac/plan.ts";

function mac(does: (steps: Step[]) => Promise<any> | any = () => ({})) {
	const sent: Step[][] = [], shown: string[] = [], state = { on: true, job: "t1" as string | undefined, click: false };
	const control: Control = new Control(async ({ id, call }: any) => {
		if (call.message === "see") return control.reply(id, { window: { id: 4, app: "Beats", title: "One" }, complete: true, controls: ['k1 button "New" [1,1 9x9]'] });
		if (call.message === "look") return control.reply(id, { picture: "p1", width: 10, height: 10, jpeg: "" });
		if (call.message !== "do") return;
		sent.push(call.steps); const r = await does(call.steps);
		control.reply(id, { status: "done", left: 0, outcomes: call.steps.map((s: Step, step: number) => ({ step, act: s.act, status: "done" })), ...r });
	}, () => {}, () => {});
	const helper = new Helper(control, { listening: () => state.on, job: thread => thread === state.job ? state.job : undefined, show: s => shown.push(s), say() {}, find: () => [], allow: async () => state.click });
	return { sent, shown, state, helper, ask: (action: string, more = {}) => helper.handle({ thread: "t1", action, ...more }, new AbortController().signal) as Promise<any> };
}
const hats = { act: "burst", on: { picture: "p1", x: 0, y: 0 }, size: [160, 80], grid: [16, 8], what: "Drum steps", rows: { 0: "x...", 7: "x==." } } as Step;

test("a pattern becomes clicks and drags", () => {
	expect((expand(hats) as Step).hits).toEqual([[0, 0], [4, 0], [8, 0], [12, 0], [0, 7, 2, 7], [4, 7, 6, 7], [8, 7, 10, 7], [12, 7, 14, 7]]);
	expect((expand({ act: "burst", grid: [64, 24], notes: [[0, 3, 4]], repeat: [2, 16] } as Step) as Step).hits).toEqual([[0, 3, 3, 3], [16, 3, 19, 3]]);
	expect((expand({ act: "burst", taps: ["a", "right*3"] } as Step) as Step).taps).toEqual(["a", "right", "right", "right"]);
	expect([{ rows: { 0: "x" } }, { grid: [4, 4], rows: { 0: "x...x" } }, { grid: [4, 4], rows: { 0: "o" } }, { hits: [[1]] }, { taps: ["a*999"] }, {}].map(s => typeof expand({ act: "burst", ...s } as Step))).toEqual(Array(6).fill("string"));
});
test("only the thread with his job, while Riff is on", async () => {
	const m = mac(), steps = [{ act: "click", on: "k1" }];
	expect((await m.ask("see")).controls).toHaveLength(1);
	expect((await m.ask("do", { thread: "t2", steps })).error).toContain("doesn't have his Mac");
	expect((await m.ask("ask", { thread: "t2", text: "finish the drums" })).error).toContain("didn't allow"); m.state.click = true;
	await m.ask("ask", { thread: "t2", text: "finish the drums" });
	m.helper.tell("t1", "double the tempo");
	expect((await m.ask("see", { thread: "t2" })).said).toBeUndefined(); // its own view and corrections only
	expect((await m.ask("do", { thread: "t2", steps })).status).toBe("done");
	expect((await m.ask("see")).said).toEqual(["double the tempo"]);
	m.state.on = false; expect((await m.ask("do", { steps })).error).toContain("isn't on"); expect(m.sent).toHaveLength(1);
	expect(m.sent[0][0]).toMatchObject({ window: 4, expect: "New" }); // never whichever window is in front
});
test("a correction comes back before anything else is done, and between steps", async () => {
	const m = mac(() => { if (m.sent.length === 2) m.helper.tell("t1", "no, the other track"); }); await m.ask("see");
	m.helper.tell("t1", "make it 174"); const held = await m.ask("do", { steps: [hats] });
	expect(held).toMatchObject({ status: "not started", said: ["make it 174"] }); expect(m.sent).toHaveLength(0);
	const r = await m.ask("do", { steps: [structuredClone(hats), structuredClone(hats), structuredClone(hats)] });
	expect(r).toMatchObject({ status: "paused", left: 1, said: ["no, the other track"] }); expect(m.sent).toHaveLength(2);
});
test("Stop ends it, and nothing slips in before the job is called off", async () => {
	const m = mac(() => new Promise(() => {})); await m.ask("see");
	const going = m.ask("do", { steps: [hats, hats].map(s => structuredClone(s)) }); while (!m.sent.length) await Bun.sleep(1);
	m.helper.stop(); expect(await going).toMatchObject({ status: "stopped" }); setTimeout(() => m.state.job = undefined, 300);
	expect((await m.ask("do", { steps: [hats] })).error).toContain("doesn't have his Mac"); expect(m.sent).toHaveLength(1);
});
