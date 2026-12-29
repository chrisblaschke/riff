// "Feedback: ..." from any app reaches the one thread that looks after that app. T3, Astra and the Mac app are stand-ins.
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { rmSync } from "node:fs";

mock.module("../server/vad.ts", () => ({ FRAME: 512, Vad: { create: async () => ({ async score(pcm: Int16Array) { return pcm[0] ? 1 : 0; }, reset() {} }) } }));
mock.module("../server/pocket.ts", () => ({ RATE: 24000, async *speak() {} }));
const { MacSession } = await import("../server/mac/session.ts");
const { Brain } = await import("../server/mac/brain.ts");
const { Worker } = await import("../server/mac/worker.ts");
const { feedback } = await import("../server/mac/feedback.ts");
const { meant, onlyWhere } = await import("../server/mac/where.ts");
const { load } = await import("../server/mac/places.ts");

const now = Date.now(), row = (id: string, title: string, project: string, more = {}) => ({ id, title, project, projectId: "p-" + project, env: "local", host: "", at: now - 3_600_000, ...more });
const rows = [row("riff1", "Upkeep", "Voice"), row("riff2", "Riff ideas", "Voice", { at: now }), row("kiln1", "Kiln timer feedback", "kiln-timer"), row("kiln2", "Glaze chart", "kiln-timer", { at: now }), row("corr", "Map corrections", "Atlas"), row("menu", "Menu page", "Orchard"), row("other", "Tide tables", "Sea")];
const dir = `/tmp/riff-feedback-${process.pid}`, KILN = { id: 5, app: "Google Chrome", url: "https://kiln-timer.example/", title: "Firing" }, NOTES = { id: 4, app: "Notes" };
const until = async (f: () => unknown, ms = 4000) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await Bun.sleep(5); expect(!!f()).toBe(true); };
afterAll(() => { rmSync(dir, { recursive: true, force: true }); delete process.env.RIFF_FEEDBACK_THREAD; });
beforeEach(async () => { rmSync(dir, { recursive: true, force: true }); process.env.RIFF_FEEDBACK_THREAD = "local/riff1"; await load({ rows, pages: [], apps: [], now }); });

function setup({ heard = "", rounds = [] as any[], question = undefined as any } = {}) {
	const sent: { to: string; text: string }[] = [], read: string[] = [], asked: any[][] = [], messages: any[] = [];
	const t3 = { async call(name: string, a: any): Promise<any> {
		if (name === "t3_thread_wait") return new Promise(() => {});
		if (name === "t3_thread_read") { read.push(a.threadId); return { thread: { title: rows.find(r => r.id === a.threadId)?.title, status: "running" }, items: [{ type: "assistant_message", text: "The fix is live." }] }; }
		if (name === "t3_thread_send") { sent.push({ to: a.threadId, text: a.message }); return { threadId: a.threadId, runId: "r" + sent.length, delivery: "started", link: `t3-thread://v2/local/${a.threadId}` }; }
		if (name === "t3_thread_launch") throw Error("never a new thread");
		return { threads: [] };
	} };
	const worker = new Worker({ t3, pending: async () => undefined } as any, dir + "/mac-worker.json", 5, [1]); let selected = "menu";
	worker.app = { state: async () => { const r = rows.find(r => r.id === selected)!, spot = { environmentId: "local", threadId: r.id, title: r.title }; return { focused: true, thread: spot, main: spot }; }, run: async () => ({ ok: true }) };
	if (question) Object.defineProperty(worker, "asked", { get: () => question });
	const state = { front: NOTES as any, heard };
	const brain = new Brain(async ({ items }) => { asked.push(items); const r = rounds.shift() ?? "Fine."; return { items: typeof r === "string" ? [{ type: "message", role: "assistant", content: [{ type: "output_text", text: r }] }] : r, text: typeof r === "string" ? r : "" } as any; }, null, async () => ({ words: state.heard, voice: "his", to: "riff" }));
	brain.racing = false;
	const mac = new MacSession(data => {
		if (typeof data !== "string") return; const m = JSON.parse(data); messages.push(m); if (m.type !== "call") return;
		const answer = (reply: object) => setTimeout(() => send({ type: "reply", id: m.id, reply }), 1);
		if (m.call.message === "see") answer({ window: state.front, ...m.call.address ? { address: true } : { complete: true, controls: [] } }); if (m.call.message === "look") answer({ pictures: [] });
	}, undefined, async () => undefined, undefined, brain, worker);
	const send = (m: object) => mac.receive(JSON.stringify({ gen: 1, ...m })); let n = 0;
	const look = (front: any) => { state.front = front; send({ type: "view", n: ++n, pictures: [], front: { window: front, controls: [] } }); };
	send({ type: "hello", displays: [], apps: [] }); send({ type: "listen", on: true }); look(NOTES);
	const captions = () => messages.filter(m => m.type === "caption").map(m => m.text as string);
	const says = async (words: string, front?: any) => { if (front) look(front); const was = messages.length; send({ type: "typed", text: words }); await until(() => messages.slice(was).findLast(m => m.type === "state")?.state === "idle"); await Bun.sleep(20); };
	const frames = (n: number, loud: boolean) => { for (let i = 0; i < n; i++) mac.receive(new Uint8Array(640).fill(loud ? 7 : 0)); };
	return { worker, mac, sent, read, asked, messages, captions, says, look, select: (id: string) => { selected = id; }, choose: (n: number) => send({ type: "choice", id: messages.findLast(m => m.options?.length).id, n }), aloud: (words: string) => { state.heard = words; frames(30, true); frames(40, false); } };
}

test("only feedback he's giving counts, not the word", () => {
	const known = (n: string) => /^(?:riff|kiln timer|jam)$/i.test(n), of = (s: string) => { const f = feedback(s, known); return f && [f.kind, f.app].filter(Boolean).join(" "); };
	for (const [said, is] of [["Feedback: the caption covers the button.", "send"], ["Feedback, then the caption covers the button", "send"], ["Hey Riff, feedback, don't open a new tab and then close it.", "send"], ["feedback make the caption bigger", "send"], ["Riff feedback the orb is too big", "send Riff"],
		["Feedback on Jam: the kits jump", "send Jam"], ["Feedback about the Kiln Timer the dial sticks", "send Kiln Timer"], ["feedback for the Jam app, the kits jump", "send Jam"], ["Jam feedback, the kits jump", "send Jam"], ["Feedback on Sundial: it's slow", "send Sundial"], ["Feedback on the menu: it's too wide", "send"], ["Feedback: form fields lose focus", "send"],
		["Feedback.", "what"], ["Feedback on Jam.", "what Jam"], ["How's my feedback going?", "status"], ["Any update on the Jam feedback?", "status Jam"], ["How's the feedback on Jam going?", "status Jam"], ["Send feedback on Sundial to this thread.", "pin Sundial"], ["Use this thread for Jam feedback", "pin Jam"],
		["feedback form", undefined], ["Feedback from Sam says it's slow", undefined], ["Open the feedback page", undefined], ["Send that as feedback to this thread", undefined], ["Feedback we got was good", undefined], ["Tell Sam thanks for the feedback", undefined], ["Feedback, the orb is, never mind", undefined], ["How's the Sundial feedback going?", undefined]] as const) expect([said, of(said)]).toEqual([said, is]);
});

test("feedback goes to Riff's own thread by id, whatever is in front and wherever the last job went, with no model", async () => {
	const a = setup({ question: { requestId: "q", id: "1", question: "Delete the old map?", options: ["Yes", "No"] } }); // an open question from T3 doesn't get it as an answer
	await a.worker.start("Tell the Tide tables thread to use feet.", {}, new AbortController().signal, undefined, { thread: "Tide tables" });
	const words = "Feedback: you sent it to the wrong thread, and the delete button is hidden. Don't make me ask twice.";
	await a.says(words, { id: 9, app: "T3 Code", title: "Tide tables" }); a.mac.close();
	expect(a.sent.map(s => s.to)).toEqual(["other", "riff1"]); expect(a.asked).toHaveLength(0); expect(a.captions()).toContain("Feedback sent to Riff.");
	expect(a.sent[1].text).toContain(words); expect(a.sent[1].text).toContain("duplicate"); expect(a.sent[1].text).toContain('"app":"T3 Code"');
	expect(a.worker.sends.all.map(r => r.state)).toEqual(["sent", "sent"]); // the earlier one stands
});

test("another app's feedback: asked once, then straight there, and by voice to another thread", async () => {
	const a = setup();
	await a.says("Feedback: the dial sticks.", KILN); expect(a.sent).toEqual([]);
	const q = a.messages.findLast(m => m.options?.length); expect(q.options).toEqual(["Kiln timer feedback", "Glaze chart", "Riff’s own"]);
	a.choose(0); await until(() => a.sent.length); expect(a.sent[0]).toMatchObject({ to: "kiln1", text: expect.stringContaining("Feedback: the dial sticks.") });
	await until(() => a.captions().some(c => /^Feedback sent to/.test(c))); a.asked.length = 0;
	await a.says("Feedback, the numbers are too small."); await a.says("Riff feedback, you're too slow."); await a.says("Feedback on Kiln Timer: add a bell.", NOTES);
	expect(a.sent.map(s => s.to)).toEqual(["kiln1", "kiln1", "riff1", "kiln1"]);
	a.select("menu"); await a.says("Send feedback on Kiln Timer to this thread."); await a.says("Kiln timer feedback: the bell is loud."); a.mac.close();
	expect(a.sent.at(-1)!.to).toBe("menu"); expect(a.asked).toHaveLength(0);
	const b = setup(); await b.says("Feedback on kiln timer, it's off by one."); b.mac.close(); expect(b.sent.map(s => s.to)).toEqual(["menu"]); // after a restart
});

test("feedback alone asks what, and the answer is sent; how it's going reads that thread", async () => {
	const a = setup({ rounds: ["The fix is live."] });
	await a.says("Feedback."); expect(a.sent).toEqual([]); expect(a.messages.some(m => m.question === "What’s the feedback?")).toBe(true);
	await a.says("The delete button is hidden."); expect(a.sent).toEqual([{ to: "riff1", text: expect.stringContaining("The delete button is hidden.") }]);
	a.read.length = 0; await a.says("How's my feedback going?"); a.mac.close();
	expect(a.read).toEqual(["riff1"]); expect(a.sent).toHaveLength(1); expect(a.captions()).toContain("The fix is live.");
});

test("spoken feedback waits for his exact words, and moving it to Riff's thread sends it once", async () => {
	const job = (args: object) => [{ type: "function_call", call_id: "j", name: "job", arguments: JSON.stringify(args) }];
	const a = setup({ rounds: [job({ thread: "feedback" })] }); a.aloud("Okay so that one there, pass it on as feedback, the bar is too wide."); await until(() => a.sent.length); a.mac.close();
	expect(a.sent).toEqual([{ to: "riff1", text: expect.stringContaining("the bar is too wide") }]); expect(a.captions()).toContain("Feedback sent to Riff.");
	const b = setup({ rounds: [job({ thread: "riff feedback", redirect: true }), "Moved."] });
	await b.worker.start("The bar is too wide.", {}, new AbortController().signal, undefined, { thread: "Tide tables" });
	await b.says("No, that was Riff's."); b.mac.close(); expect(b.sent.map(s => s.to)).toEqual(["other", "riff1"]); expect(b.sent[1].text).toContain("The bar is too wide.");
});

test("words heard better a moment later replace what hasn't been read, or follow it", async () => {
	for (const waiting of [true, false]) {
		const sent: string[] = [], t3 = { async call(name: string, a: any): Promise<any> {
			if (name === "t3_thread_wait") return new Promise(() => {}); if (name === "t3_queue") return {};
			if (name === "t3_thread_send") { sent.push(a.threadId + ": " + a.message); return { threadId: a.threadId, runId: "r" + sent.length, delivery: waiting ? "queued" : "steered" }; }
			return { thread: {}, items: [] };
		} }, worker = new Worker({ t3, pending: async () => undefined } as any, null, 5, [1]), { thread, held } = worker.feedback.where({ kind: "send", text: "x" }, NOTES, "Feedback, the kits jam.");
		await worker.start(held.words, {}, new AbortController().signal, held.note, { to: { thread } }); await worker.reheard(worker.sends.last!, "Feedback, the kits jump.", {});
		expect(sent).toHaveLength(2); expect(sent[1]).toStartWith("riff1: "); expect(sent[1]).toContain("Feedback, the kits jump."); expect(sent[1]).toContain("duplicate"); expect(sent[1].includes("this one counts")).toBe(!waiting);
		expect(worker.sends.all.map(r => r.state)).toEqual(["sent", waiting ? "back" : "sent"]); worker.stop();
	}
});

test("\"the correct thread\" is no thread's name, so his last one stands", async () => {
	const said = "I'd say it, and it would go to the correct thread for Riff, and then it would be triaged.", a = setup(), signal = new AbortController().signal;
	for (const w of ["Tell the Menu page thread to use blue.", "Tell the Menu page thread to use bold."]) await a.worker.start(w, {}, signal, undefined, { thread: "Menu page" });
	await a.worker.start(said, {}, signal, undefined, { thread: "last" }); a.mac.close(); expect(a.sent.map(s => s.to)).toEqual(["menu", "menu", "menu"]);
	for (const w of ["correct", "proper", "appropriate", "most relevant", "existing"]) { expect(meant(`Send it to the ${w} thread.`)).toBeUndefined(); expect(meant(`Tell the ${w} thread to stop.`)).toBeUndefined(); expect(onlyWhere(`The ${w} thread.`)).toBeUndefined(); }
	expect(meant("Send it to the Map corrections thread.")).toEqual({ to: "named", name: "Map corrections" });
});
