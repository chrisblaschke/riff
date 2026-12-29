// "Feedback: ..." from any app reaches the one thread that looks after that app. T3, Astra and the Mac app are stand-ins.
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { rmSync } from "node:fs";

mock.module("../server/vad.ts", () => ({ FRAME: 512, Vad: { create: async () => ({ async score(pcm: Int16Array) { return pcm[0] ? 1 : 0; }, reset() {} }) } }));
mock.module("../server/pocket.ts", () => ({ RATE: 24000, async *speak() {} }));
// Off, these are as quiet as with nothing installed, as other test files share them. Sound is one number: 7 is his recording, 8 him today, 9 someone else.
const ears = { on: false, text: "" }, real = { ...await import("../server/mac/speaker.ts") };
mock.module("../server/ears/index.ts", () => ({ listening: () => () => {}, earsWarm: () => ears.on, warmEars: async () => {}, hear: (start: number) => ears.on ? { push: async () => ({ text: ears.text, words: ears.text.split(" ").map((text, i) => ({ text, ms: start + i * 300 })), final: true, ended: .9 }), close() {} } : undefined }));
mock.module("../server/mac/speaker.ts", () => ({ ...real, voice: async (pcm: Int16Array) => ears.on ? new Float32Array(({ 7: [1, 0], 8: [.8, .6], 9: [0, 1] } as any)[pcm.find(x => x !== 0)!]) : undefined }));
const { MacSession } = await import("../server/mac/session.ts");
const { Brain } = await import("../server/mac/brain.ts");
const { Worker } = await import("../server/mac/worker.ts");
const { feedback, paused } = await import("../server/mac/feedback.ts");
const { directJob, meant, onlyWhere } = await import("../server/mac/where.ts");
const { load } = await import("../server/mac/places.ts");

const now = Date.now(), row = (id: string, title: string, project: string, more = {}) => ({ id, title, project, projectId: "p-" + project, env: "local", host: "", at: now - 3_600_000, ...more });
const rows = [row("riff1", "Upkeep", "Voice"), row("riff2", "Riff ideas", "Voice", { at: now }), row("kiln1", "Kiln timer feedback", "kiln-timer"), row("kiln2", "Glaze chart", "kiln-timer", { at: now }), row("corr", "Map corrections", "Atlas"), row("menu", "Menu page", "Orchard"), row("other", "Tide tables", "Sea")];
const dir = `/tmp/riff-feedback-${process.pid}`, KILN = { id: 5, app: "Google Chrome", url: "https://kiln-timer.example/", title: "Firing" }, NOTES = { id: 4, app: "Notes" };
const until = async (f: () => unknown, ms = 4000) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await Bun.sleep(5); expect(!!f()).toBe(true); };
afterAll(() => { rmSync(dir, { recursive: true, force: true }); delete process.env.RIFF_FEEDBACK_THREAD; });
beforeEach(async () => { rmSync(dir, { recursive: true, force: true }); process.env.RIFF_FEEDBACK_THREAD = "local/riff1"; await load({ rows, pages: [], apps: [], now }); ears.on = false; });

function setup({ heard = "", rounds = [] as any[], question = undefined as any } = {}) {
	const sent: { to: string; text: string }[] = [], read: string[] = [], asked: any[][] = [], messages: any[] = [], out = { slow: 0, owner: "" };
	const t3 = { async call(name: string, a: any): Promise<any> {
		if (name === "t3_thread_wait") return new Promise(() => {});
		if (name === "t3_thread_read") { read.push(a.threadId); return { thread: { ...out.owner && { startedBy: { personId: out.owner } }, title: rows.find(r => r.id === a.threadId)?.title, status: "running" }, items: [{ type: "assistant_message", text: "The fix is live." }] }; }
		if (name === "t3_thread_send") { await Bun.sleep(out.slow); sent.push({ to: a.threadId, text: a.message }); return { threadId: a.threadId, runId: "r" + sent.length, delivery: "started", link: `t3-thread://v2/local/${a.threadId}` }; }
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
	return Object.assign(out, { brain, worker, mac, sent, read, asked, messages, captions, says, look, select: (id: string) => { selected = id; }, choose: (n: number) => send({ type: "choice", id: messages.findLast(m => m.options?.length).id, n }), aloud: (words: string) => { state.heard = words; frames(30, true); frames(40, false); } });
}

test("only feedback he's giving, plainly, skips the model", () => {
	const known = (n: string) => /^(?:riff|kiln timer|sundial)$/i.test(n), of = (s: string) => { const f = feedback(s, known); return f && [f.kind, f.app].filter(x => !!x).join(" "); };
	for (const [said, is] of [["Feedback: the caption covers the button.", "send"], ["Feedback, then the caption covers the button", "send"], ["Hey Riff, feedback, don't open a new tab and then close it.", "send"], ["Feedback: form fields lose focus", "send"], ["Feedback on this page: it's slow", "send"],
		["Riff feedback, the orb is too big", "send Riff"], ["Feedback on Sundial: the hands jump", "send Sundial"], ["feedback for the Sundial app, the hands jump", "send Sundial"], ["Kiln timer feedback, the bell is loud", "send Kiln timer"], ["Okay, Riff feedback: it's slow", "send Riff"], ["Hey Riff, Riff feedback: it's slow", "send Riff"], ["Riff's feedback: it's slow", "send Riff"], ["Sundial's feedback: it's slow", "send Sundial"], ["Riff, feedback: it's slow", "send"],
		["Feedback.", "what"], ["Feedback on Sundial.", "what Sundial"], ["How's my feedback going?", "status"], ["Any update on the Sundial feedback?", "status Sundial"], ["How's the feedback on Sundial going?", "status Sundial"], ["Send feedback on Tide Tables to this thread.", "pin Tide Tables"], ["Use this thread for Sundial feedback", "pin Sundial"]] as const) expect([said, of(said)]).toEqual([said, is]);
	for (const said of ["feedback form", "Feedback from Sam says it's slow", "Open the feedback page", "Send that as feedback to this thread", "Feedback modal is clipped.", "Feedback doesn't load.", "Tell Sam thanks for the feedback", "Feedback, the orb is, never mind", "Feedback, don't send that.", "How's the Tide Tables feedback going?",
		"Feedback on the design doc needs to be sent.", "Feedback about the plan is in Slack.", "Feedback on Sundial Live: it freezes", "Feedback on Sundial needs to be sent.", "Is that Riff feedback?", "For Riff feedback, use Slack.", "With Riff feedback, it's easy."]) expect([said, of(said)]).toEqual([said, undefined]);
});

test("a pause is heard in the sound when the quick words leave it out", () => {
	const pcm = new Int16Array(16 * 2000).fill(3000), words = [{ text: "Feedback", ms: 5000 }, { text: "form", ms: 5900 }, { text: "fields", ms: 6200 }];
	expect(paused(words, pcm, 5000)).toBe("Feedback form fields"); pcm.fill(20, 16 * 500, 16 * 850); expect(paused(words, pcm, 5000)).toBe("Feedback, form fields");
	pcm.fill(3000).fill(20, 16 * 500, 16 * 640); expect(paused(words, pcm, 5000)).toBe("Feedback form fields"); // only the end of a "k"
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

test("what's in front is only a guess, so each place is asked about once, even with a pin", async () => {
	const a = setup(), PAGE = { id: 6, app: "Google Chrome", url: "http://localhost:4000/report", title: "Kiln Timer | Review" };
	a.worker.feedback.pin("Kiln Timer", { threadId: "kiln1", host: "", project: "", projectId: "", title: "Kiln timer feedback", root: "" });
	await a.says("Feedback: the table is too wide.", PAGE); expect(a.sent).toEqual([]); expect(a.messages.findLast(m => m.options?.length).options).toEqual(["Kiln timer feedback", "Riff’s own"]);
	a.choose(1); await until(() => a.sent.length); expect(a.sent[0].to).toBe("riff1"); expect(a.sent[0].text).toContain("Feedback on Riff, from using it"); await until(() => a.captions().includes("Feedback sent to Riff."));
	await a.says("Feedback: the text is too small."); await a.says("Feedback on this page: too long."); await a.says("Feedback on Kiln Timer: add a bell."); expect(a.sent.map(s => s.to)).toEqual(["riff1", "riff1", "riff1", "kiln1"]);
	const { feedback } = a.worker, about = (front: object) => feedback.about({ kind: "send", text: "x" }, front).key;
	expect(about({ app: "Notes" })).toBe("riff"); expect(about({ app: "Google Chrome", url: "https://mail.example/", title: "Kiln Timer" })).toBe("riff"); // somebody else's page can say anything
	expect(feedback.about({ kind: "send", text: "x" }, { url: "http://localhost:1/", project: "/code/kiln-timer" })).toEqual({ key: "kilntimer", name: "Kiln Timer", apart: true });
	expect(() => feedback.where({ kind: "send", text: "x", app: "Quince" }, {}, "x")).toThrow("send feedback on Quince to this thread"); a.mac.close(); // Riff's isn't offered for an app he named
});

test("feedback alone asks what, and the answer is sent; how it's going reads that thread", async () => {
	const a = setup({ rounds: [[{ type: "function_call", call_id: "j", name: "job", arguments: JSON.stringify({ thread: "feedback" }) }], "The fix is live."] });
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

test("his own voice sends at once; anyone else's, or words that turn out not to be feedback, never stay sent", async () => {
	const said = "Feedback, the hands stick.", run = async (voice: number, second: object, { wait = 60, slow = 0 } = {}) => {
		const a = setup({ rounds: [[{ type: "function_call", call_id: "j", name: "job", arguments: JSON.stringify({ thread: "feedback" }) }], "No."] }); ears.on = true; ears.text = said;
		a.brain.turns.push({ at: Date.now(), his: true, audio: new Int16Array(32_000).fill(7), items: [], heard: "hello" } as any);
		const heard = Promise.withResolvers<any>(); (a.brain as any).hear = () => heard.promise; a.slow = slow;
		for (let i = 0; i < 110; i++) a.mac.receive(new Uint8Array(new Int16Array(320).fill(i < 70 ? voice : 0).buffer));
		await Bun.sleep(800); const first = a.sent.length; setTimeout(() => heard.resolve({ voice: "his", to: "riff", words: said, ...second }), wait); await Bun.sleep(wait + 300); if (!slow) a.mac.close(); return { a, first, state: a.worker.sends.last?.state };
	};
	const mine = await run(8, {}); expect([mine.first, mine.a.sent.length, mine.state]).toEqual([1, 1, "sent"]);
	const better = await run(8, { words: "Feedback, the hands jump." }); expect(better.a.sent.map(s => /the hands (\w+)/.exec(s.text)![1])).toEqual(["stick", "jump"]);
	// The better words come while the first are still on their way to T3.
	const during = await run(8, { words: "Feedback, the hands jump." }, { wait: 0, slow: 900 }); expect(during.first).toBe(0);
	await until(() => during.a.sent.length === 2); expect(during.a.sent[1].text).toContain("the hands jump"); during.a.mac.close();
	for (const second of [{ words: "Feed bags are on sale." }, { voice: "else" }, { voice: "unknown", to: "other" }]) { const r = await run(8, second); expect([second, r.first, r.a.sent.length, r.state]).toEqual([second, 1, 1, "back"]); expect(r.a.captions().some(c => /wasn’t feedback|didn’t sound/.test(c))).toBe(true); }
	expect((await run(9, {})).a.sent).toHaveLength(1); // hoarse, but the better listen knows him
	for (const second of [{ voice: "else", to: "riff" }, { voice: "unknown", to: "other" }, { voice: "unknown", to: "unsure" }, { voice: "unknown", to: "riff" }]) { const r = await run(9, second); expect([second, r.a.sent.length]).toEqual([second, 0]); }
}, 30_000);

test("when he switched threads while saying which one feedback goes to, he picks", async () => {
	const a = setup(), spot = (id: string) => ({ environmentId: "local", threadId: id, title: rows.find(r => r.id === id)!.title }); let n = 0;
	a.worker.app = { state: async () => { const s = spot(n++ ? "menu" : "other"); return { focused: true, thread: s, main: s }; }, run: async () => ({ ok: true }) } as any;
	await a.says("Send feedback on Kiln Timer to this thread."); a.choose(1); await until(() => a.worker.feedback.named("kiln timer feedback")); a.mac.close(); expect(a.worker.feedback.named("kiln timer feedback")!.threadId).toBe("menu"); expect(a.sent).toEqual([]);
});

test("a teammate's thread never becomes the one for feedback", async () => {
	await load({ rows: [...rows, row("hers", "Dial notes", "Shared", { by: "Sam" })], pages: [], apps: [], now }); const a = setup();
	a.select("hers"); await a.says("Send feedback on Kiln Timer to this thread."); expect(a.worker.feedback.named("kiln timer feedback")).toBeUndefined();
	a.select("menu"); a.owner = "sam"; await a.says("Send feedback on Kiln Timer to this thread."); expect(a.worker.feedback.named("kiln timer feedback")).toBeUndefined(); // the list doesn't say, T3 does
	process.env.RIFF_FEEDBACK_THREAD = "local/hers"; await a.says("Riff feedback, the bar is wide."); a.mac.close(); expect(a.sent).toEqual([]);
});

test("words heard better a moment later replace what hasn't been read, or follow it", async () => {
	for (const waiting of [true, false]) {
		const sent: string[] = [], t3 = { async call(name: string, a: any): Promise<any> {
			if (name === "t3_thread_wait") return new Promise(() => {}); if (name === "t3_queue") return {};
			if (name === "t3_thread_send") { sent.push(a.threadId + ": " + a.message); return { threadId: a.threadId, runId: "r" + sent.length, delivery: waiting ? "queued" : "steered" }; }
			return { thread: {}, items: [] };
		} }, worker = new Worker({ t3, pending: async () => undefined } as any, null, 5, [1]), { thread, held } = worker.feedback.where({ kind: "send", text: "x" }, NOTES, "Feedback, the hands stick.");
		await worker.start(held.words, {}, new AbortController().signal, worker.feedback.note(held.feedback!, thread), { to: { thread } }); await worker.reheard(worker.sends.last!, "Feedback, the hands jump.", {});
		expect(sent).toHaveLength(2); expect(sent[1]).toStartWith("riff1: "); expect(sent[1]).toContain("Feedback, the hands jump."); expect(sent[1]).toContain("duplicate"); expect(sent[1].includes("this one counts")).toBe(!waiting);
		expect(worker.sends.all.map(r => r.state)).toEqual(["sent", waiting ? "back" : "sent"]); worker.stop();
	}
});

test("\"the correct thread\" is no thread's name, so his last one stands", async () => {
	const said = "I'd say it, and it would go to the correct thread for Riff, and then it would be triaged.", a = setup(), signal = new AbortController().signal;
	for (const w of ["Tell the Menu page thread to use blue.", "Tell the Menu page thread to use bold."]) await a.worker.start(w, {}, signal, undefined, { thread: "Menu page" });
	await a.worker.start(said, {}, signal, undefined, { thread: "last" }); a.mac.close(); expect(a.sent.map(s => s.to)).toEqual(["menu", "menu", "menu"]);
	for (const w of ["correct", "proper", "appropriate", "most relevant", "existing"]) { expect(meant(`Send it to the ${w} thread.`)).toBeUndefined(); expect(meant(`Tell the ${w} thread to stop.`)).toBeUndefined(); expect(onlyWhere(`The ${w} thread.`)).toBeUndefined(); }
	expect(directJob("Send that to the other thread.")).toBe("other");
	expect(meant("Send it to the Map corrections thread.")).toEqual({ to: "named", name: "Map corrections" });
});
