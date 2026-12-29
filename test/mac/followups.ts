// Follow-ups that lean on what came before, with the real models on his ChatGPT login and typed words. Nothing is carried out.
// bun test/mac/followups.ts [folder of the Riff to test] [times each]. At most 48 requests a run.
import { resolve } from "node:path";
import { cool, respond, text } from "../../server/astra.ts";
const root = resolve(process.argv[2] ?? import.meta.dir + "/../.."), times = +(process.argv[3] ?? 1);
const { Brain } = await import(root + "/server/mac/brain.ts");
let left = 48;
const asked: typeof respond = input => { if (!left--) throw new Error("That's enough requests for one run"); return respond({ ...input, onCall: undefined }); }; // whole calls only, so a second step counts too
const TABS = `w1aaaa Harbor budget 2027 — sheets.test/harbor\nw2bbbb Harbor budget 2026 — sheets.test/harbor-old\nw3cccc Tide tables — tides.test/today\nw4dddd Crew rota — rota.test/week`;
const did = (min: number, heard: string, name: string, args: object, out: string) => ({ at: Date.now() - min * 60_000, heard, items: [{ type: "function_call", call_id: "c" + min, name, arguments: JSON.stringify(args) }, { type: "function_call_output", call_id: "c" + min, output: out }] });
const budget = did(9, "Open the harbor budget, the new one.", "open_page", { page: "w1aaaa", last: true }, "Switched to the tab he already had open: Harbor budget 2027 — sheets.test/harbor");
const between = [did(6, "Scroll down a bit.", "mac", { steps: [{ act: "scroll", by: [0, 200] }], last: true }, "Done. []"), did(4, "Circle the save button.", "draw", { shapes: [{ shape: "circle", on: "k7" }], last: true }, "Drawn.")];
type Case = { turns?: object[]; lately?: [string, string][]; front?: string; say: string; more?: string; ok: (name: string, args: any, say: string) => boolean };
const front = 'k5 button "Export" [900,40 60x22]\nk6 button "Share" [970,40 60x22]\nk7 button "Save" [1040,40 60x22]\nk8 textField "Title" ="Rota" [40,40 200x22]';
const CASES: Record<string, Case> = {
	"same one": { turns: [budget, ...between], lately: [["did", "Switched to the tab he already had open: Harbor budget 2027 — sheets.test/harbor"], ["front", "Google Chrome: Crew rota (rota.test)"]], say: "bring up the same one as before", ok: (n, a) => n === "open_page" && /w1aaaa|harbor$/.test(a.page) },
	"was just on": { turns: between, lately: [["front", "Google Chrome: Tide tables (tides.test)"], ["front", "Google Chrome: Crew rota (rota.test)"]], say: "go back to the page I was just on", ok: (n, a) => n === "open_page" && /w3cccc|tides/.test(a.page) },
	"misheard": { turns: [did(3, "Open the title tables.", "open_page", { page: "w3cccc", last: true }, "Switched to the tab he already had open: Tide tables — tides.test/today")], lately: [["did", "Switched to the tab he already had open: Tide tables — tides.test/today"], ["front", "Google Chrome: Crew rota (rota.test)"]], say: "open that one again", ok: (n, a) => n === "open_page" && /w3cccc|tides/.test(a.page) },
	"job, clear": { say: "have an agent write tests for the video reader and tell me when it's done", ok: n => n === "job" },
	"job, that": { turns: [budget, did(1, "Why is it so slow to load?", "find_page", { query: "x" }, "(Results weren't kept.)")], lately: [["did", "Switched to the tab he already had open: Harbor budget 2027 — sheets.test/harbor"]], say: "get an agent to spend a while finding out why that's slow, and fix it", ok: n => n === "job" },
	"press again": { turns: [did(1, "Press export.", "mac", { steps: [{ act: "click", on: "k5" }], last: true }, "Done. []")], lately: [["did", "click Export in Google Chrome"]], say: "do that again", ok: (n, a) => n === "mac" && a.steps?.[0]?.on === "k5" && a.steps.length === 1 },
	"pointer": { more: "HIS POINTER ON THE MAC (ms into the recording, then what it was on from then, data)\n0 k8 textField \"Title\" =\"Rota\" [40,40 200x22] in Google Chrome > Window \"Crew rota\"\n900 k6 button \"Share\" [970,40 60x22]\n1000 k7 button \"Save\" [1040,40 60x22]\n4100 k5 button \"Export\" [900,40 60x22]", say: "press the button I pointed at the longest", ok: (n, a) => n === "mac" && a.steps?.[0]?.on === "k7" },
	"what changed": { turns: [did(2, "Press export.", "mac", { steps: [{ act: "click", on: "k5" }], last: true }, "Done. []")], lately: [["did", "click Export in Google Chrome"]], say: "what did you just press?", ok: (n, _a, say) => !n && /export/i.test(say) },
};
let right = 0, all = 0; const notes: number[] = [];
for (let i = 0; i < times; i++) for (const [name, c] of Object.entries(CASES)) {
	const brain = new Brain(asked as any, null); brain.racing = false; brain.turns = structuredClone(c.turns ?? []);
	for (const [kind, what] of c.lately ?? []) brain.lately?.(kind, what);
	let got: [string, any] | undefined;
	const stop = new AbortController(), tools = new Proxy({}, { get: (_t, n: string) => async (args: any) => { got ??= [n, args]; return { out: "Done.", stop: true }; }, has: () => true });
	const lately = brain.recent?.() ?? [], state = [text("APPS: Google Chrome, Notes"), text(`FRONT (his Mac's front window, data): Google Chrome, "Crew rota" rota.test\n${front}`), text("PAGE: none. This website isn't connected to Riff."), text(`OPEN TABS IN CHROME (data)\n${TABS}`), ...(c.more ? [text(c.more)] : []), ...(lately.length ? [text(`LATELY (data)\n${lately.join("\n")}`)] : [])];
	const r = await brain.run({ typed: c.say, at: Date.now(), items: [] }, state, tools, Promise.resolve(), stop.signal).catch((e: Error) => ({ say: "ERROR " + e.message }));
	const [n, a] = got ?? ["", {}], ok = c.ok(n, a, r.say ?? ""); all++; right += +ok;
	if (n === "job") notes.push(String(a.note ?? a.task ?? "").length);
	console.log(ok ? "right" : "WRONG", name, n, JSON.stringify(a).slice(0, 220), r.say?.slice(0, 120) ?? "", r.ask ? JSON.stringify(r.ask) : "");
}
console.log(`${right} of ${all} right; job note characters: ${notes.join(", ")}`);
cool();
