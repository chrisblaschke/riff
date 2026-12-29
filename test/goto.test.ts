// The Mac's one conversation, through the real session with a scripted Astra, Mac app, page and T3.
import { afterEach, expect, mock, test } from "bun:test";
import { rmSync } from "node:fs";

mock.module("../server/vad.ts", () => ({ FRAME: 512, Vad: { create: async () => ({ async score(pcm: Int16Array) { return pcm[0] ? 1 : 0; }, reset() {} }) } }));
mock.module("../server/pocket.ts", () => ({ RATE: 24000, async *speak() {} }));
process.env.RIFF_EARS = "x"; let said = "", streams = false, noTranscript = false;
mock.module("../server/ears/index.ts", () => ({ listening: () => () => {}, earsWarm: () => true, warmEars: async () => {}, hear: (_: number, onWords: (h: object) => void) => ({ push: async () => { if (noTranscript) return; const h = { text: said, words: said.split(" ").map((text, i) => ({ text, ms: i * 100 })), final: true, ended: .9 }; if (streams) onWords(h); return h; }, stop() {}, close() {}, end() {}, forget() {} }) }));
const real = await import("../server/mac/places.ts");
let answer: any, delay = 0; const opened: string[] = [];
mock.module("../server/mac/places.ts", () => ({ ...real, warmPlaces() {}, goTo: async (w: string) => { if (!/^(?:open|go to)/i.test(w)) return; await Bun.sleep(delay); return answer; }, openPlace: async (p: any) => { opened.push(p.id); return { out: "Opened: " + p.name }; } }));
const { MacSession, echoed, trail } = await import("../server/mac/session.ts");
const { Brain } = await import("../server/mac/brain.ts");
const { Speech } = await import("../server/speech.ts");
const { Worker, Unsure } = await import("../server/mac/worker.ts");
const { hand } = await import("../server/mac/hands.ts");

const reply = (items: object[], text = "") => ({ items, text, first: 0, total: 0, tier: "none", usage: undefined }) as any;
const call = (name: string, args = {}) => ({ type: "function_call", call_id: name + Math.random(), name, arguments: JSON.stringify(args) });
const until = async (f: () => unknown, ms = 3000) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await Bun.sleep(5); expect(!!f()).toBe(true); };
const click = { act: "click", on: "k1" }, URL = "https://a.test/";

type Round = object[] | string | ((items: any[], signal: AbortSignal) => Promise<object[] | string>);
/** `rounds` is what Astra answers, one after another. `does` is what the Mac app says to each batch of steps. */
function app(rounds: Round[], { does = () => "done" as any, page, worker, heard = "sample words", whose = "riff" as "riff" | "unsure" | "other", voice = "his" as "his" | "else" | "unknown", hands = [] as any[], front = { id: 4, pid: 9, app: "Google Chrome", url: URL } as any, brain: shared = undefined as any } : { brain?: any; does?: (n: number) => any; page?: any; worker?: any; heard?: string | Promise<string>; whose?: "riff" | "unsure" | "other"; voice?: "his" | "else" | "unknown"; hands?: any[]; front?: any } = {}) {
	const messages: any[] = [], sent: any[][] = [], batches: any[] = [];
	const mine = new Brain(async ({ items, signal }) => {
		sent.push(items); const r = rounds.shift(), v = typeof r === "function" ? await r(items, signal!) : r ?? "";
		return typeof v === "string" ? reply(v ? [{ type: "message", role: "assistant", content: [{ type: "output_text", text: v }] }] : [], v) : reply(v);
	}, null, async () => ({ words: await heard, voice, to: whose }), async (name, args) => { hands.push([name, args]); return { out: "ok" }; });
	mine.racing = false; const brain: InstanceType<typeof Brain> = shared ?? mine; if (shared) Object.assign(shared, { request: (mine as any).request, hear: mine.hear, hand: mine.hand });
	const state = { front, controls: ['k1 button "Save" [1,1 9x9]', 'k2 button "Next" [20,1 9x9]'] };
	const websites = page && { find: () => page.now?.() ?? page, intent: async () => undefined };
	const mac = new MacSession(data => {
		if (typeof data !== "string") return;
		const m = JSON.parse(data); messages.push(m);
		if (m.type !== "call") return;
		const answer = (r: object) => setTimeout(() => send({ type: "reply", id: m.id, reply: r }), 1);
		if (m.call.message === "see") { const window = { ...state.front }; if (m.call.address) return app.delay ? void setTimeout(() => answer({ window, address: true }), app.delay) : answer({ window, address: true }); answer({ window, complete: true, controls: state.controls }); }
		if (m.call.message === "look") answer({ pictures: [] });
		if (m.call.message === "do") { batches.push(m.call.steps); const status = does(batches.length); if (status !== "lost") answer({ status, left: 0, outcomes: [{ step: 0, status, ...(status === "needs approval" && { approval: "tok" }) }] }); }
	}, undefined, async () => undefined, websites, brain, worker);
	let gen = 1; const send = (m: object) => mac.receive(JSON.stringify({ gen, ...m }));
	const view = (n: number) => send({ type: "view", n, pictures: [], front: { window: state.front, controls: state.controls } });
	send({ type: "hello", displays: [], apps: [{ name: "Notes" }] }); send({ type: "listen", on: true }); if (app.onCall) send({ type: "company", on: true }); view(1);
	const frames = (n: number, loud: boolean) => { for (let i = 0; i < n; i++) mac.receive(new Uint8Array(640).fill(loud ? 7 : 0)); };
	return { brain, mac, send, view, state, frames, sent, batches, messages, hands, typed: (text: string) => send({ type: "typed", text }), say: () => { frames(30, true); frames(40, false); }, stop: () => { gen++; send({ type: "user", did: "stop" }); },
		captions: () => messages.filter(m => m.type === "caption").map(m => m.text), idle: () => until(() => messages.at(-1)?.type === "state" && messages.at(-1).state === "idle" || messages.findLast(m => m.type === "state")?.state === "idle"), outs: () => sent.at(-1)!.filter(x => x.type === "function_call_output").map(x => x.output as string) };
}
app.delay = 0; app.onCall = false;
afterEach(() => { app.onCall = false; });
function fakePage() {
	const p = { identity: {}, project: "p", tab: "t", url: URL, used: 1, edits: [] as string[], pick() {}, stop() {}, undo: () => true, pointing: () => "", describe: () => "PAGE @1", deliver: async () => true,
		async apply(ops: string, _w: string, _p: string, current: () => boolean) { if (!current()) return; p.edits.push(ops); return "Changed: it"; } };
	return p as typeof p & { now?: () => any };
}
const fakeWorker = (over = {}) => { const w = { stops: 0, jobs: [] as string[], answers: [] as string[], asked: undefined as any, busy: false, news: undefined, resume() {}, told() {}, stop() { w.stops++; return true; }, async start(_: string, _d: object, _s: AbortSignal, note: string) { w.jobs.push(note); }, async answer(_: object, a: any) { w.answers.push(a.words); }, ...over }; return w; };


const A = { kind: "thread", id: "a", name: "Riff speed" }, B = { kind: "thread", id: "b", name: "Riff site" }, slow = (r: any, ms: number) => async () => { await Bun.sleep(ms); return r; };
const steps = [call("mac", { steps: [click], last: true })];
const fresh = (a: any, ms: number) => { answer = a; delay = ms; opened.length = 0; };
test("keep identical pictures across new AX readings, but always send current controls and invalidate changed pixels", async () => {
	const was = said; said = "Read this"; streams = true;
	try {
		for (const changed of [false, true]) {
			const a = app(["OK."], { heard: said });
			const view = (n: number, jpeg: string) => a.send({ type: "view", n, why: "speech",
				pictures: [{ picture: "p" + n, display: 1, width: 800, height: 600, jpeg, captured: n }],
				front: { window: a.state.front, ms: n, readMs: n, controls: [n === 2 ? "k1 button Old" : "k2 button Current"] } });
			view(2, "original"); a.frames(30, true);
			await until(() => a.messages.some(m => m.type === "caption" && !m.final));
			view(3, changed ? "changed" : "original"); a.frames(40, false);
			await until(() => a.sent.length);
			const request = JSON.stringify(a.sent[0]);
			expect(request).toContain(changed ? "Picture p3" : "Picture p2");
			expect(request).toContain("k2 button Current");
			expect(request).not.toContain("k1 button Old");
			a.mac.close();
		}
	} finally { streams = false; said = was; }
});
test("a clear name opens, and the brain does nothing", async () => {
	fresh({ open: A }, 10); const a = app([slow(steps, 60)]); a.typed("Open the Riff speed thread"); await until(() => opened.length); await Bun.sleep(150); await a.idle();
	expect(opened).toEqual(["a"]); expect(a.batches.length).toBe(0); expect(JSON.stringify(a.brain.turns)).toContain("Opened: Riff speed"); expect(a.brain.turns.length).toBe(1); a.mac.close();
});
test("even when the brain answers first by a hair", async () => { fresh({ open: A }, 30); const a = app([steps]); a.typed("Open the Riff speed thread"); await until(() => opened.length); await Bun.sleep(80); expect(a.batches.length).toBe(0); a.mac.close(); });
test("the brain's first step wins over a slow lookup", async () => { fresh({ open: A }, 400); const a = app([steps]); const t = performance.now(); a.typed("Open the Riff speed thread"); await until(() => a.batches.length); console.log("brain step after", Math.round(performance.now() - t)); await Bun.sleep(500); expect(opened).toEqual([]); a.mac.close(); });
test("a lookup by the brain doesn't stop it, and leaves nothing behind", async () => {
	fresh({ open: A }, 150); const a = app([[call("find_page", { query: "riff" })], slow(steps, 200)]); a.typed("Open the Riff speed thread"); await until(() => opened.length); await Bun.sleep(300);
	expect(a.batches.length).toBe(0); expect(a.brain.turns.length).toBe(1); a.typed("thanks"); await until(() => a.sent.length > 2); a.mac.close();
});
test("nothing found costs the brain nothing", async () => { fresh(undefined, 300); const a = app([steps]); const t = performance.now(); a.typed("Open the thing"); await until(() => a.batches.length); expect(performance.now() - t).toBeLessThan(200); a.mac.close(); });
test("not a go-to", async () => { fresh({ open: A }, 0); const a = app([steps]); a.typed("Save it"); await until(() => a.batches.length); expect(opened).toEqual([]); a.mac.close(); });
test("ties are asked, and his answer opens one", async () => {
	fresh({ ties: [A, B] }, 10); const a = app([slow(steps, 100), slow("hm", 100)]); a.typed("Open the Riff thread"); await until(() => a.messages.some(m => m.type === "question" && m.options?.length)); const q = a.messages.find(m => m.type === "question" && m.options?.length);
	expect(q.options.length).toBe(2); expect(opened).toEqual([]); fresh(undefined, 0); a.typed("Option 2"); await until(() => opened.length); expect(opened).toEqual(["b"]); expect(a.batches.length).toBe(0); a.mac.close();
});
test("a guess is asked", async () => { fresh({ ties: [A] }, 10); const a = app([slow(steps, 100), slow("hm", 100)]); a.typed("Open the Riff thread"); await until(() => a.messages.some(m => m.type === "question" && m.options?.length)); fresh(undefined, 0); a.typed("yes"); await until(() => opened.length); a.mac.close(); });
test("by voice", async () => { fresh({ open: A }, 10); said = "Open the Riff speed thread"; const a = app([slow(steps, 150), slow(steps, 150)], { heard: said }); a.say(); await until(() => opened.length); await Bun.sleep(300); expect(a.batches.length).toBe(0); console.log(a.captions()); a.mac.close(); });
test("someone else's voice", async () => { fresh({ open: A }, 100); said = "Open the Riff speed thread"; const a = app([slow(steps, 400), slow(steps, 400)], { heard: said, voice: "else", whose: "other" }); a.say(); await Bun.sleep(900); expect(opened).toEqual([]); a.mac.close(); });
test("asking someone else which one leaves nothing behind, whether that comes out before or after", async () => {
	for (const late of [0, 1, 5, 250]) {
		fresh({ ties: [A] }, 10); said = "Open the Riff thread"; const heard = Promise.withResolvers<object>(), saved: any[] = [], a = app([slow("hm", 100), slow("hm", 50)]); (a.brain as any).hear = () => heard.promise; a.brain.save = t => void saved.push(t);
		const asked = () => a.messages.some(m => m.type === "question" && m.options?.length); a.say(); await until(asked); await Bun.sleep(late); heard.resolve({ words: said, voice: "else", to: "other" }); await Bun.sleep(60);
		expect([a.brain.turns.length, saved.length, a.brain.asking]).toEqual([0, 0, undefined]); fresh(undefined, 0); a.typed("yes"); await Bun.sleep(150); expect(opened).toEqual([]); a.mac.close();
	}
});
test("someone else's command doesn't lose which one he was being asked", async () => {
	fresh({ ties: [A, B] }, 10); const a = app([slow("hm", 100), [call("bash", { command: "ls" })], slow("hm", 100)], { voice: "else", whose: "other" }); a.typed("Open the Riff thread"); await until(() => a.messages.some(m => m.type === "question" && m.options?.length));
	fresh(undefined, 0); said = "Run that again"; a.say(); await until(() => a.sent.length >= 2); await Bun.sleep(100); expect(a.hands).toEqual([]); a.typed("Option 2"); await until(() => opened.length); expect(opened).toEqual(["b"]); a.mac.close();
});
test("an answer to someone else, before it's known who that was, doesn't lose it either", async () => {
	fresh({ ties: [A, B] }, 10); const a = app([slow("hm", 100), "It is 3 PM."]), heard = Promise.withResolvers<object>(); a.typed("Open the Riff thread"); await until(() => a.messages.some(m => m.type === "question" && m.options?.length));
	fresh(undefined, 0); said = "What time is it"; (a.brain as any).hear = () => heard.promise; a.say(); await until(() => a.captions().includes("It is 3 PM.")); heard.resolve({ words: said, voice: "else", to: "other" }); await Bun.sleep(40);
	a.typed("Option 2"); await until(() => opened.length); expect(opened).toEqual(["b"]); a.mac.close();
});
test("once he's been answered, the old choices are gone at once, whenever the verdict comes, and Stop keeps them gone", async () => {
	for (const stop of [false, true]) {
		fresh({ ties: [A, B] }, 10); const a = app([slow("hm", 100), "It is 3 PM.", "hm", "hm"]), heard = Promise.withResolvers<object>(); a.typed("Open the Riff thread"); await until(() => a.messages.some(m => m.type === "question" && m.options?.length));
		fresh(undefined, 0); said = "What time is it"; (a.brain as any).hear = () => heard.promise; a.say(); await until(() => a.captions().includes("It is 3 PM."));
		if (stop) { a.stop(); heard.resolve({ words: said, voice: "else", to: "other" }); await Bun.sleep(40); }
		a.typed("Option 2"); await Bun.sleep(150); heard.resolve({ words: said, voice: "his", to: "riff" }); await Bun.sleep(40); expect(opened).toEqual([]); a.mac.close();
	}
});
test("half a sentence to someone else isn't waited for, whether that's known before or after", async () => {
	for (const late of [false, true]) {
		fresh(undefined, 0); const heard = Promise.withResolvers<object>(), a = app([[call("wait")], "Done."]); (a.brain as any).hear = () => heard.promise; const other = { words: "Hey Alex can you delete", voice: "else", to: "other" }; if (!late) heard.resolve(other);
		const state = () => a.messages.findLast(m => m.type === "state")?.state; said = "Hey Alex can you delete"; a.say(); await until(() => a.sent.length === 1);
		if (late) { await Bun.sleep(3200); expect(state()).toBe("hearing"); heard.resolve(other); } await Bun.sleep(60); expect(state()).toBe("idle");
		// Use a request that needs the planner: an exact app name now takes the local route.
		a.frames(200, false); said = "What was the last thing we discussed?"; (a.brain as any).hear = async () => ({ words: said, voice: "his", to: "riff" }); a.say(); await until(() => a.sent.length === 2); expect(JSON.stringify(a.sent[1].at(-1))).not.toContain("Alex"); a.mac.close();
	}
}, 10_000);
test("typing that sends waits for the second listen on a website too", async () => {
	for (const voice of ["his", "else"]) {
		fresh(undefined, 0); said = "type yes and press enter"; const heard = Promise.withResolvers<object>(), a = app([[call("mac", { steps: [{ act: "type", on: "k1", text: "yes\n" }], last: true })]]); (a.brain as any).hear = () => heard.promise;
		a.say(); await until(() => a.sent.length === 1); await Bun.sleep(400); expect(a.batches.length).toBe(0); heard.resolve({ words: said, voice, to: "riff" }); await Bun.sleep(100); expect(a.batches.length).toBe(voice === "his" ? 1 : 0); a.mac.close();
	}
});
test("someone else being asked which one doesn't lose his", async () => {
	fresh({ ties: [A, B] }, 10); const heard = Promise.withResolvers<object>(), a = app([slow("hm", 100), slow("hm", 100), slow("hm", 100)]), asked = () => a.messages.filter(m => m.type === "question" && m.options?.length).length; (a.brain as any).hear = () => heard.promise;
	a.typed("Open the Riff thread"); await until(() => asked() === 1); fresh({ ties: [{ ...A, id: "c", name: "Docs speed" }, { ...B, id: "d", name: "Docs site" }] }, 10); said = "Open the Docs thread"; a.say(); await until(() => asked() === 2);
	heard.resolve({ words: said, voice: "else", to: "other" }); await Bun.sleep(50); fresh(undefined, 0); a.typed("Option 2"); await until(() => opened.length); expect(opened).toEqual(["b"]); a.mac.close();
});
test("a yes that starts while someone else's request is still being checked needs his click", async () => {
	fresh(undefined, 0); const theirs = Promise.withResolvers<object>(); let n = 0; const a = app(["Delete all five photos?", [call("read", { path: "/x" })], [call("bash", { command: "rm x" })], "Click to confirm."]); (a.brain as any).hear = () => n++ ? Promise.resolve({ words: "Yes.", voice: "his", to: "riff" }) : theirs.promise;
	a.typed("tidy up"); await until(() => a.captions().includes("Delete all five photos?")); said = "read that file"; a.say(); await until(() => a.brain.turns.length === 2); said = "Yes."; a.frames(10, true); await Bun.sleep(30);
	theirs.resolve({ words: "read that file", voice: "else", to: "other" }); await until(() => a.brain.turns.length === 1); a.frames(20, true); a.frames(40, false); await until(() => a.captions().includes("Click to confirm.")); expect(a.hands).toEqual([]); a.mac.close();
});
test("stopping forgets which one, and a click on an answer counts while it's still asking", async () => {
	fresh({ ties: [A, B] }, 10); const a = app([slow(steps, 100), slow("hm", 50), slow("hm", 50)]); const asked = () => a.messages.filter(m => m.type === "question" && m.options?.length).length;
	a.typed("Open the Riff thread"); await until(() => asked() === 1); a.stop(); fresh(undefined, 0); a.typed("Option 2"); await Bun.sleep(400); expect(opened).toEqual([]); a.mac.close();
});
test("only reading doesn't wait to find out who spoke", async () => {
	for (const command of ["ls", "touch x"]) {
		fresh(undefined, 0); said = "what's in my code folder"; const a = app([[call("bash", { command })], "Done."]); (a.brain as any).hear = () => new Promise(() => {});
		a.say(); await until(() => a.sent.length >= 1); await Bun.sleep(100); a.mac.close(); expect(a.hands.length).toBe(command === "ls" ? 1 : 0);
	}
});
test("a command that changes something needs the second listen to have made out his words", async () => {
	fresh(undefined, 0); said = "make a folder"; const a = app([[call("bash", { command: "touch x" })], "Say it again?"]); (a.brain as any).hear = async () => ({ words: "", voice: "unknown", to: "unsure" });
	a.say(); await until(() => a.sent.length === 2); a.mac.close(); expect(a.hands).toEqual([]);
});
test("a command planned from a misheard word is planned again from the right one", async () => {
	fresh(undefined, 0); said = "Um, make a folder called blue"; const a = app([[call("bash", { command: "mkdir blue" })], [call("bash", { command: "mkdir glue" })], "Done."]); (a.brain as any).hear = async () => ({ words: "Make a folder called glue.", voice: "his", to: "riff" });
	a.say(); await until(() => a.hands.length === 1); a.mac.close(); expect(a.hands[0][1].command).toBe("mkdir glue"); expect(JSON.stringify(a.sent[1])).toContain("called glue");
});
test("on a call, only he can mute himself", async () => {
	for (const voice of ["his", "unknown"]) {
		app.onCall = true; fresh(undefined, 0); said = ""; const a = app([[call("wait")]]); (a.brain as any).hear = async () => ({ words: "Mute yourself.", voice, to: voice === "his" ? "riff" : "other" });
		a.say(); await Bun.sleep(150); a.mac.close(); expect(a.messages.some(m => m.type === "muted")).toBe(voice === "his");
	}
});
test("a cough doesn't stop what he asked for, but words do, even ones only the second listen makes out", async () => {
	const was = said;
	for (const [first, second, runs] of [["", "", 1], ["no wait", "no wait", 0], ["", "stop", 0]] as const) {
		fresh(undefined, 0); said = first; const a = app([slow(steps, 400), "Okay."], { heard: second }); a.typed("Save it"); await until(() => a.sent.length); await Bun.sleep(20); a.say();
		await Bun.sleep(600); expect(a.batches.length).toBe(runs); a.mac.close();
	}
	said = was;
});
test("cutting in starts one new request, not one for every word", async () => {
	const was = said, cut: boolean[] = []; fresh(undefined, 0); said = "no wait"; streams = true;
	const a = app([slow(steps, 400), async (_: any, s: AbortSignal) => { await Bun.sleep(50); cut.push(s.aborted); return "Okay."; }], { heard: "no wait" }); a.typed("Save it"); await until(() => a.sent.length); await Bun.sleep(20); a.say();
	await until(() => a.captions().includes("Okay.")); expect(a.batches.length).toBe(0); expect(a.sent.length).toBe(2); expect(cut).toEqual([false]); a.mac.close(); said = was; streams = false;
});
test("a sound still being checked doesn't stop what he typed or did since", async () => {
	const was = said; said = ""; fresh(undefined, 0); const heard = Promise.withResolvers<string>();
	const a = app([slow(steps, 5000), slow(steps, 300)], { heard: heard.promise }); a.typed("Save it"); await until(() => a.sent.length); await Bun.sleep(20); a.say(); await Bun.sleep(80);
	a.typed("Save this"); await until(() => a.sent.length > 1); heard.resolve("stop"); await until(() => a.batches.length); a.mac.close(); said = was;
});
test("someone else talking doesn't stop what he asked for", async () => {
	const was = said; said = ""; fresh(undefined, 0); const a = app([slow(steps, 400)], { heard: "lunch is ready", voice: "else", whose: "other" }); a.typed("Save it"); await until(() => a.sent.length); await Bun.sleep(20); a.say(); await until(() => a.batches.length); a.mac.close(); said = was;
});

// ---- sending
async function mail() {
	const row = (id: string, title: string, project: string) => ({ id, title, project, projectId: project, env: "local", host: "", at: Date.now() });
	await real.load({ rows: [row("b1", "Billing", "Shop"), row("b2", "Billing", "Clock"), row("dial", "Sundial", "Clock")], pages: [], apps: [], now: Date.now() });
	const sent: any[] = [], ran: any[] = [], queue = new Set<string>();
	const worker = new Worker({ t3: { async call(name: string, a: any) {
		if (name === "t3_thread_send") { sent.push(a); queue.add("r" + sent.length); return { threadId: a.threadId, runId: "r" + sent.length, delivery: "queued", link: `t3-thread://v2/local/${a.threadId}` }; }
		if (name === "t3_queue") { if (a.action === "list") return { items: [...queue].map(queuedRunId => ({ queuedRunId })) }; queue.delete(a.queuedRunId); return {}; }
		if (name === "t3_thread_wait") return new Promise(() => {}); return { thread: {}, items: [] };
	} }, pending: async () => undefined } as any, null, 5, [1]);
	const on = { focused: true, thread: { environmentId: "local", threadId: "dial", title: "Sundial" }, main: null }; worker.app = { state: async () => on, run: async (id, more) => { ran.push({ id, ...more }); return { ok: true }; } };
	return { worker, sent, ran, queue };
}
test("a teammate's newest thread is looked up and opened, and never started, also when it takes a second try", async () => {
	fresh(undefined, 0); const m = await mail(), DAY = 86_400_000, rik = { by: "Rik Marlow", person: { id: "rik", name: "Rik Marlow" }, env: "local", host: "", project: "Games" }, now = Date.now();
	await real.load({ rows: [{ ...rik, id: "old", title: "DUDU28 harbor", created: now - 9 * DAY, at: now }, { ...rik, id: "new", title: "FODA battle tuning", created: now - DAY, at: now - DAY / 2 }], pages: [], apps: [], now });
	let id = ""; const a = app([[call("threads", { who: "Rick", query: "dodo cold war submarine game", sort: "created", open: true })], async items => { id = /"id":"(h\w+)"[^}]*FODA/.exec(JSON.stringify(items.at(-1)).replaceAll('\\"', '"'))![1]; return "Harbor or battle tuning?"; }, async () => [call("threads", { query: id, open: true, last: true })]], { worker: m.worker });
	a.typed("Open Rick's thread on the Dodo cold war submarine game, the most recent one."); await until(() => a.captions().includes("Harbor or battle tuning?")); expect(opened).toEqual([]);
	a.typed("Whichever is newer. Don't open a new thread, just open the newest thread."); await until(() => opened.length); await a.idle(); expect(opened).toEqual(["t3-thread://v2/local/new"]); expect(m.sent).toEqual([]); expect(a.sent.length).toBe(3); a.mac.close();
});
test("two threads by one name: he's asked, and his pick gets his words once", async () => {
	fresh(undefined, 0); const m = await mail(), a = app([[call("job", { thread: "Sundial" })], [call("job", { thread: "Billing" })]], { worker: m.worker });
	a.typed("Tell the Billing thread to add tax and the date"); await until(() => a.messages.some(m => m.type === "question")); expect(m.sent).toEqual([]);
	expect(a.messages.find(m => m.type === "question").options).toEqual(["Billing (Shop)", "Billing (Clock)"]);
	a.typed("the second one"); await until(() => m.sent.length); await a.idle(); expect(m.sent.map(s => s.threadId)).toEqual(["b2"]); expect(m.sent[0].message).toContain("add tax and the date");
	expect(a.messages.some(m => JSON.stringify(m).includes("Sending to Billing"))).toBe(true); expect(a.captions()).toContain("Sent to Billing."); a.mac.close();
});
test("naming the thread he meant sends what he said first, and a side chat he takes back goes to the brain", async () => {
	fresh(undefined, 0); const m = await mail(), a = app([[call("job", { thread: "Billing" })], [call("job", { thread: "Billing" })]], { worker: m.worker });
	a.typed("Tell the Billing thread to add tax and the date"); await until(() => a.messages.some(m => m.type === "question"));
	a.typed("Send it to the Clock Billing thread"); await until(() => m.sent.length); await a.idle(); expect(m.sent.map(s => s.threadId)).toEqual(["b2"]); expect(m.sent[0].message).toContain("add tax and the date"); a.mac.close();
	for (const s of ["Open a side chat and ask why it's slow, actually never mind", "Open a side chat and ask why it's slow, and then open Chrome", "Ask why it's slow in a side chat, actually never mind"]) { const b = app(["Okay."], { worker: m.worker }); b.typed(s); await until(() => b.sent.length); await b.idle(); expect(m.ran).toEqual([]); b.mac.close(); }
});
test("where it went, opening it and taking it back need no model", async () => {
	fresh(undefined, 0); const m = await mail(), a = app([[call("job", { thread: "here" })]], { worker: m.worker }); a.typed("Put blue in this thread"); await until(() => a.captions().includes("Sent to Sundial."));
	const asked = a.sent.length; a.typed("Where did that go?"); await until(() => a.captions().some(c => /^To “Sundial”\. It’s waiting in line/.test(c)));
	a.typed("Open it"); await until(() => opened.length); expect(opened).toEqual(["t3-thread://v2/local/dial"]);
	expect(a.sent.length).toBe(asked); a.mac.close();
	const b = app([[call("job", { thread: "here" })]], { worker: m.worker }); b.typed("Put red in this thread"); await until(() => m.sent.length === 2); await b.idle();
	b.typed("Take that back"); await until(() => b.captions().some(c => /^Taken back/.test(c))); expect(m.queue.has("r2")).toBe(false); b.mac.close();
});
test("a side chat with its question runs T3's own command at once", async () => {
	fresh(undefined, 0); const m = await mail(), a = app([], { worker: m.worker }); a.typed("Open a side chat and ask why the dial is slow");
	await until(() => m.ran.length); expect(m.ran).toEqual([{ id: "slash:btw", text: "why the dial is slow", thread: { environmentId: "local", threadId: "dial" } }]); expect(m.sent).toEqual([]); expect(a.sent.length).toBe(0); a.mac.close();
});
test("picked by voice, it's still what he said first that goes, however fast the brain is", async () => {
	for (const second of [[call("job", { thread: "Billing", note: "hm" })], "Which one?"] as Round[]) {
		fresh(undefined, 0); const m = await mail(), heard = Promise.withResolvers<object>(), a = app([[call("job", { thread: "Billing" })], second, second], { worker: m.worker });
		a.typed("Tell the Billing thread to add tax and the date"); await until(() => a.messages.some(m => m.type === "question"));
		said = "the second one"; (a.brain as any).hear = () => heard.promise; a.say(); await Bun.sleep(400); heard.resolve({ words: "The second one.", voice: "his", to: "riff" }); await until(() => m.sent.length, 5000); await Bun.sleep(50); a.mac.close(); said = "";
		expect(m.sent.map(s => s.threadId)).toEqual(["b2"]); expect(m.sent[0].message).toContain("add tax and the date");
	}
});
test("picked by voice, the two listens may word it differently, but not pick differently", async () => {
	// The same pick needs nothing from the brain. Another one goes by the better listen, through the brain, and never to the first.
	for (const [second, brain, to] of [["The second one.", "Which one?", ["b2"]], ["The first one.", "Which one?", []], ["The first one.", [call("job", { thread: "Billing" })], ["b1"]]] as [string, Round, string[]][]) {
		fresh(undefined, 0); const m = await mail(), a = app([brain, "Which one?"], { worker: m.worker, heard: second });
		a.typed("Tell the Billing thread to add tax and the date"); await until(() => a.messages.some(m => m.type === "question"));
		said = "the second"; a.say(); await Bun.sleep(1200); a.mac.close(); said = ""; expect(m.sent.map(s => s.threadId)).toEqual(to);
	}
});
test("take that back works while it's on its way and again when T3 didn't answer, but not once he's done something else", async () => {
	for (const what of ["on its way", "no answer", "something else"]) {
		fresh(undefined, 0); const m = await mail(), t3 = (m.worker as any).dir.t3, real = t3.call, hold = Promise.withResolvers<void>(); let down = false;
		t3.call = async (name: string, args: any) => { if (down) throw Error("T3 is restarting"); if (name === "t3_thread_send" && what !== "no answer") await hold.promise; return real(name, args); };
		const a = app([[call("job", { thread: "here" })], [call("mac", { steps: [click], last: true })], "Undone."], { worker: m.worker }), took = () => a.captions().filter(c => /^(?:Taken back|Stopped|T3 didn’t answer)/.test(c)).length;
		a.typed("Put blue in this thread"); await until(() => m.worker.sends.last);
		if (what === "on its way") { a.typed("Take that back"); await until(took); expect(m.worker.sends.last!.state).toBe("back"); expect(a.sent.length).toBe(1); hold.resolve(); }
		else if (what === "no answer") {
			await until(() => m.worker.sends.last!.state === "sent"); await a.idle(); down = true; a.typed("Take that back"); await until(took); expect(m.queue.size).toBe(1);
			down = false; await a.idle(); a.typed("Take that back"); await until(() => took() === 2); expect(m.queue.size).toBe(0); expect(a.sent.length).toBe(1);
		} else {
			a.typed("Save it"); await until(() => a.batches.length); await a.idle(); hold.resolve(); await until(() => m.worker.sends.last!.state === "sent");
			const asked = a.sent.length; a.typed("Take that back"); await until(() => a.sent.length > asked); expect(m.queue.size).toBe(1);
		}
		a.mac.close();
	}
});
test("after something else has happened, or a while, open it and take that back are the brain's to read", async () => {
	fresh(undefined, 0); const m = await mail(), a = app([[call("job", { thread: "here" })], [call("mac", { steps: [click], last: true })], "Undone."], { worker: m.worker });
	a.typed("Put blue in this thread"); await until(() => m.sent.length); await a.idle(); a.typed("Save it"); await until(() => a.batches.length); await a.idle(); const asked = a.sent.length;
	a.typed("Take that back"); await until(() => a.sent.length > asked); await a.idle(); expect(m.queue.has("r1")).toBe(true); a.mac.close();
});
test("an immediate local action ends the shortcut to take back a previous send", async () => {
	fresh(undefined, 0); const m = await mail(), a = app([[call("job", { thread: "here" })], "Which action?"], { worker: m.worker });
	a.typed("Put blue in this thread"); await until(() => m.sent.length); await a.idle();
	a.send({ type: "list", all: true, front: 9, parts: { "menu 9": { app: "Google Chrome", pid: 9, items: [{ p: ["View", "Zoom In"] }] } } });
	const before = a.sent.length; a.typed("Zoom in"); await until(() => a.batches.length); await a.idle(); expect(a.sent.length).toBe(before);
	a.typed("Take that back"); await until(() => a.sent.length > before); await a.idle();
	expect(m.queue.has("r1")).toBe(true); a.mac.close();
});
test("a fallback hearing cannot launch a second shortcut after the audio planner answers", async () => {
	fresh(undefined, 0); noTranscript = true;
	const a = app(["I need a little more context."], { heard: "Zoom in" });
	try {
		(a.mac as any).recognize = async () => "zoom in";
		a.send({ type: "list", all: true, front: 9, parts: { "menu 9": { app: "Google Chrome", pid: 9, items: [{ p: ["View", "Zoom In"] }] } } });
		a.say(); await until(() => a.sent.length === 1); await a.idle(); await Bun.sleep(550);
		expect(a.batches).toHaveLength(0);
	} finally { a.mac.close(); noTranscript = false; }
});
test("one plain control is pressed without waiting for the brain, unless it changes first or fails", async () => {
	const menu = { all: true, front: 9, parts: { "menu 9": { app: "Google Chrome", pid: 9, items: [{ p: ["View", "Zoom In"] }, { p: ["File", "Delete Page"] }] } } }, slowly = () => slow(steps, 1500);
	const zoom = { act: "menu", focusPid: 9, focusWindow: 4, path: ["View", "Zoom In"], app: "Google Chrome" };
	fresh({ open: A }, 0); said = "Zoom in."; let a = app([slowly()], { heard: said }); a.send({ type: "list", ...menu }); a.say(); await until(() => a.batches.length); expect(a.batches).toEqual([[zoom]]); await a.idle(); expect(a.sent).toHaveLength(0); expect(JSON.stringify(a.brain.turns)).toContain("Did it at once"); expect(opened).toEqual([]); a.mac.close();
	a = app([slowly()], { heard: said }); a.send({ type: "list", ...menu }); a.say(); a.send({ type: "list", parts: { "menu 9": null } }); await Bun.sleep(500); expect(a.batches).toEqual([]); a.mac.close(); // gone by the time he finished
	a = app([slowly()], { heard: said }); a.send({ type: "list", ...menu }); a.say(); a.stop(); await Bun.sleep(500); expect(a.batches).toEqual([]); a.mac.close();
	a = app([steps], { does: n => n === 1 ? "failed" : "done" }); a.send({ type: "list", ...menu }); a.typed("zoom in"); await until(() => a.batches.length === 2); expect(JSON.stringify(a.sent[0])).toContain("Zoom In"); a.mac.close(); // then the brain has it
	a = app([[call("wait")]]); a.send({ type: "list", ...menu }); a.typed("delete page"); await until(() => a.sent.length); expect(JSON.stringify(a.sent[0])).toContain("CAN DO NOW"); expect(a.batches).toEqual([]); a.mac.close();
});
