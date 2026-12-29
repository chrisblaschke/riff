// Work-loss cases, with a scripted Astra and a speech detector that hears any nonzero sample.
import { expect, mock, test } from "bun:test";
import { mkdtemp, readFile } from "node:fs/promises";
import { parseHTML } from "linkedom";
import { sync } from "../client/sync.ts";

type Call = { pointer?: string; say: (text: string) => void; end: (text: string) => void; fail: () => void; aborted: boolean };
let calls: Call[] = [];
mock.module("../server/astra.ts", () => ({
	limits: {}, text: (text: string) => ({ text }), audio: () => ({}),
	ask: ({ onText, signal, parts }: any) => new Promise((ok, no) => {
		const c: Call = { pointer: parts.find((p: any) => p.text?.startsWith("POINTER"))?.text,
			say: t => onText(t), end: t => ok({ text: t, first: 0, tier: "mock" }), fail: () => no(new Error("lost connection")), aborted: false };
		signal.addEventListener("abort", () => { c.aborted = true; no(new DOMException("x", "AbortError")); });
		calls.push(c);
	}),
}));
mock.module("../server/vad.ts", () => ({ FRAME: 512, Vad: { create: async () => ({ score: async (p: Int16Array) => p[0] ? 1 : 0, reset() {} }) } }));
mock.module("../server/shot.ts", () => ({ screenshot: async () => "", unreadable: async () => [] }));
mock.module("../server/pocket.ts", () => ({ RATE: 24000, async *speak() {} }));
const { Engine } = await import("../server/engine.ts");

const tick = () => Bun.sleep(5);
async function make() {
	calls = [];
	const e = await Engine.create(await mkdtemp("/tmp/riff-unit-"), () => {});
	e.typed("start"); calls[0].end("css h1 { color: black }\npage <<<\n<h1>One</h1>\n>>>\nheard \"start\"\n"); await tick();
	calls = [];
	return { e, hear: async (ms: number, loud = true) => { for (let i = 0; i < ms / 32; i++) { e.audio(new Int16Array(512).fill(loud ? 9 : 0)); await Promise.resolve(); } await tick(); } };
}
const color = (e: any) => /color: (\w+)/.exec(e.current().css)?.[1];

test("the Mac's finished edit goes in once, and changing his mind while it's queued drops only that", async () => {
	const { e } = await make(), stop = new AbortController();
	expect(await e.apply("css h1 { color: green }", "green", "", {}, stop.signal)).toStartWith("Changed");
	expect(color(e)).toBe("green"); expect(calls).toHaveLength(0);
	await e.apply("css h1 { color: pink }", "pink", "", {}, stop.signal);
	expect([e.undoMac(), color(e), e.undoMac(), color(e), e.undoMac()]).toEqual(["pink", "green", "green", "black", undefined]);
	e.edit("slider", "css h1 { color: blue }", false); // still held
	const queued = e.apply("css h1 { color: red }", "red", "", {}, stop.signal).catch(e => e.name);
	await tick(); stop.abort(); expect(await queued).toBe("AbortError");
	e.edit("slider", "css h1 { color: blue }", true); await Bun.sleep(30);
	expect(color(e)).toBe("blue"); expect(e.past.some((p: any) => p.heard === "red")).toBe(false);
	e.stop();
});

test("an unadopted page stream cannot paint, ask, speak, commit or leave a layer", async () => {
	for (const disposition of ["mac", "stop", "page"]) {
		const { e } = await make(), controller = new AbortController();
		e.page.tab = "77";
		const before = e.base, history = e.past.length, pointer = "0.2s over @h2";
		const staged = e.prepareMac({ audio: new Int16Array(320) }, pointer, controller.signal)!;
		expect(calls).toHaveLength(1); expect(calls[0].pointer).toContain(pointer);
		const reply = 'css h1 { color: red }\nsay "Test reply"\nask "Red?"\nheard "untrusted"\n';
		calls[0].say(reply); calls[0].end(reply); await tick();
		expect(e.layers).toHaveLength(0); expect(e.base).toBe(before);
		expect(e.past).toHaveLength(history); expect(e.speech.open).toBeUndefined();
		expect(color(e)).toBe("black");
		if (disposition === "page") e.typed("red", undefined, pointer, {}, new Int16Array(320), staged);
		if (disposition === "stop") controller.abort();
		staged.discard(); await tick();
		expect(calls).toHaveLength(1);
		expect(calls[0].aborted).toBe(disposition !== "page");
		expect(color(e)).toBe(disposition === "page" ? "red" : "black");
		expect(e.past.length).toBe(history + Number(disposition === "page"));
		if (disposition === "page") {
			expect(e.speech.open?.question).toBe("Red?");
			expect(e.past.at(-1)?.heard).toBe("red");
		}
		e.stop();
	}
});

test("a page that changed before the gate cannot use a stale buffered edit", async () => {
	const { e } = await make(); e.page.tab = "77";
	const preview = e.prepareMac({ typed: "red" }, "", new AbortController().signal)!;
	calls[0].end("css h1 { color: red }\n"); await tick();
	e.moved("78");
	e.typed("red", undefined, "", {}, undefined, preview);
	await tick(); expect(color(e)).toBe("black");
	expect(calls[0].aborted).toBe(true); expect(calls).toHaveLength(2);
	e.stopMac();
});

test("Stop after adoption cuts the same stream off before it can save", async () => {
	const { e } = await make(); e.page.tab = "77";
	const preview = e.prepareMac({ typed: "red" }, "", new AbortController().signal)!;
	e.typed("red", undefined, "", {}, undefined, preview);
	await tick(); calls[0].say("css h1 { color: red }\n"); await tick();
	expect(color(e)).toBe("red"); e.stopMac();
	calls[0].end("css h1 { color: red }\n"); await tick();
	expect(calls[0].aborted).toBe(true); expect(color(e)).toBe("black");
});

test("Mac ownership follows a closer look: stop, choice and undo refer to the new layer", async () => {
	for (const cancel of [true, false]) {
		const { e } = await make(), owner: { n?: number } = {};
		const original = e.typed("red", undefined, "@1", owner);
		calls[0].end("deep <<<red>>>\n"); await tick();
		expect(calls).toHaveLength(2); expect(owner.n).not.toBe(original);
		expect(e.lastEdit).toBe(owner.n);
		if (cancel) e.stopMac();
		calls[1].end(ASK); await tick();
		expect(calls[1].aborted).toBe(cancel);
		if (!cancel) {
			expect(e.speech.open?.layer).toBe(owner.n);
			e.pick(e.speech.open!.id, 2, "@1"); expect(color(e)).toBe("blue");
			expect(e.lastEdit).toBe(owner.n); e.undo();
		}
		expect(color(e)).toBe("black");
	}
});

test("a queued save and an in-flight facts query are both removed from page history after Stop", async () => {
	const { SitePage } = await import("../server/apps/site.ts");
	const dir = await mkdtemp("/tmp/riff-stop-"), file = dir + "/index.html";
	const html = "<h1>Hello</h1>";
	await Bun.write(file, html);
	const site = new SitePage({ id: "test", root: dir, name: "local", origins: [] }, dir);
	const asked = Promise.withResolvers<void>(), messages: any[] = [];
	const e = await Engine.create(dir, (m: any) => { messages.push(m); if (m.what === "facts") asked.resolve(); }, undefined, site);
	calls = [];
	e.typed("red", undefined, "@h1"); calls[0].end("css h1 { color: red }\n");
	await asked.promise;
	e.typed("blue", undefined, "@h1"); calls[1].end("css h1 { color: blue }\n"); await tick();
	expect(e.past).toHaveLength(2);
	await e.stopMac();
	for (const m of messages.filter(m => m.what === "facts")) site.receive({ type: "reply", ask: m.ask, facts: [{ n: 1 }] });
	await site.save(e.base, "unrelated save");
	expect(messages.filter(m => m.what === "facts")).toHaveLength(1);
	expect(e.past).toHaveLength(0); expect(e.base.edits).toEqual([]);
	expect(site.view(e.current()).edits).toHaveLength(0);
	expect(await Bun.file(file).text()).toBe(html);
	site.close();
});

test("Stop drops both a finished Mac layer blocked by another turn and a half-parsed one", async () => {
	const { e } = await make(), before = e.base;
	e.typed("hold", undefined, ""); e.typed("second", undefined, "");
	calls[0].say("css h1 { color: red }\npage <<<\n<h1>Half");
	calls[1].end("css h1 { color: blue }\n"); await tick();
	expect(e.layers.map(l => l.done)).toEqual([false, true]);
	await e.stopMac(); calls[0].end("css h1 { color: red }\n"); await tick();
	expect(e.layers).toEqual([]); expect(e.base).toBe(before); expect(e.past).toHaveLength(1);
});

test("a Mac option without operations keeps its owner when the answer requests a closer look", async () => {
	const { e } = await make(), owner: { n?: number } = {};
	e.typed("Which?", undefined, "over @1", owner);
	calls[0].end('ask "Which?"\noption "A"\noption "B"\n'); await tick();
	e.pick(e.speech.open!.id, 2, "over @1", owner);
	const choice = owner.n; calls[1].end("deep <<<look closer>>>\n"); await tick();
	expect(owner.n).not.toBe(choice); expect(owner.n).toBe(e.lastEdit);
	await e.stopMac(); expect(calls[2].aborted).toBe(true);
});

test("an answer cut off twice leaves the page as it was", async () => {
	const { e } = await make(), before = e.base;
	e.typed("redo it all");
	calls[0].say("page <<<\n<h2>Half"); calls[0].fail(); await tick();
	calls[1].say("page <<<\n<h2>Half"); calls[1].fail(); await tick();
	expect(e.base).toBe(before); expect(e.current().body).toContain("One"); expect(e.layers.length).toBe(0);
});
test("an early guess isn't kept when the full answer fails", async () => {
	const { e, hear } = await make();
	await hear(1700); calls[0].end("css h1 { color: red }\n"); await tick();
	expect(color(e)).toBe("red");
	await hear(1700, false);
	for (let i = 1; i < calls.length; i++) { calls[i].fail(); await tick(); }
	expect(color(e)).toBe("black"); expect(e.layers.length).toBe(0);
});
test("pointing at speech onset survives VAD latency; a cleared pin doesn't win", async () => {
	const { e, hear } = await make();
	e.pointer({ id: "left", what: "card" });
	await hear(320, false); await hear(64);
	e.pointer({ id: "right", what: "card" });
	await hear(320);
	e.pointer({ id: "other", what: "card", pinned: true });
	e.pointer({ id: "", what: "", clear: true });
	await hear(300, false);
	expect(calls).toHaveLength(1);
	expect(calls[0].pointer).toMatch(/@left[\s\S]*@right/);
	expect(calls[0].pointer).not.toContain("PINNED");
	e.stop();
});

test("resuming after a pause cancels the pending deletion, even before the correction returns", async () => {
	const { e, hear } = await make();
	await hear(500); await hear(300, false); await hear(500);
	expect(calls[0].aborted).toBe(true);
	calls[0].say("remove @2-1\n");
	expect(e.current().body).toContain("One");
	await hear(1600, false); calls.at(-1)!.end("none"); await tick();
	expect(e.past.length).toBe(1);
});

test("an abandoned slider drag doesn't block later saves", async () => {
	const { e } = await make();
	e.edit("x", "token --x 4px\n", false); e.typed("red"); calls[0].end("css h1 { color: red }\nheard \"red\"\n"); await tick();
	e.hush(); expect(e.layers.length).toBe(0); expect(e.base.css).toContain("--x: 4px"); expect(e.base.css).toContain("red");
});
test("Esc while talking doesn't leave it deaf", async () => {
	const { e, hear } = await make();
	await hear(500); e.stop(); await hear(400, false); await hear(500); await hear(300, false);
	expect(calls.length).toBe(1);
});
test("undo takes back the edit on screen, not the one before it", async () => {
	const { e, hear } = await make();
	await hear(500); await hear(300, false); calls[0].end("css h1 { color: red }\nheard \"red\"\n"); await tick();
	expect(color(e)).toBe("red");
	e.undo(); expect(color(e)).toBe("black"); expect(e.past.length).toBe(1);
	await hear(1600, false); expect(color(e)).toBe("black");
});
test("\"undo\" then \"never mind\" undoes nothing", async () => {
	const { e, hear } = await make();
	await hear(500); await hear(300, false); await hear(500); await hear(300, false);
	calls[0].end("undo 1\nheard \"undo\"\n"); await tick(); calls[1].end("none\nheard \"undo, never mind\"\n"); await tick(); await hear(1600, false);
	expect(e.past.length).toBe(1); expect(e.current().body).toContain("One");
});
test("a title change is saved, and spoken undo works", async () => {
	const { e, hear } = await make();
	e.typed("title"); calls[0].end("title \"New\"\nheard \"title\"\n"); await tick();
	expect(e.base.title).toBe("New"); await Bun.sleep(150); expect(await readFile(e.dir + "/index.html", "utf8")).toContain("<title>New</title>");
	await hear(500); await hear(300, false); calls[1].end("undo 1\nheard \"undo\"\n"); await tick(); await hear(1600, false);
	expect(e.base.title).toBe("Untitled");
});
const ASK = "css h1 { color: red }\nask \"This, or blue?\"\noption \"This\"\noption \"Blue\"\ncss h1 { color: blue }\nheard \"color it\"\n";
test("picking an option replaces the first try, as one undo", async () => {
	const { e } = await make();
	e.typed("color it"); calls[0].end(ASK); await tick();
	expect(color(e)).toBe("red"); expect(e.speech.open?.options.length).toBe(2);
	e.pick(e.speech.open!.id, 2); expect(color(e)).toBe("blue"); expect(e.speech.open).toBeUndefined(); expect(e.past.length).toBe(2);
	e.undo(); expect(color(e)).toBe("black");
});
test("a spoken pick works while the first answer is still open, and more edits go on top", async () => {
	const { e, hear } = await make();
	await hear(500); await hear(300, false); calls[0].end(ASK); await tick();
	await hear(500); await hear(300, false); calls[1].end("pick 2\ncss h1 { margin: 0 }\nheard \"the second one, no margin\"\n"); await tick(); await hear(1600, false);
	expect(color(e)).toBe("blue"); expect(e.base.css).toContain("margin: 0"); expect(e.layers.length).toBe(0);
});
test("a pick made after other changes doesn't undo them", async () => {
	const { e } = await make();
	e.typed("color it"); calls[0].end(ASK); await tick();
	e.edit("x", "css h1 { margin: 4px }\n", true);
	e.pick(e.speech.open!.id, 2); expect(color(e)).toBe("blue"); expect(e.base.css).toContain("margin: 4px"); expect(e.past.length).toBe(4);
});
test("the model that edits the page can't answer another agent's question; a click can", async () => {
	const { e } = await make(), answer = e.speech.ask("Ship it?", ["Yes", "Not yet"]);
	e.typed("red"); calls[0].end("css h1 { color: red }\nheard \"red\"\n"); await tick();
	expect(e.speech.open?.question).toBe("Ship it?");
	e.typed("after lunch"); calls[1].end("answer \"after lunch\"\nheard \"after lunch\"\n"); await tick();
	expect(e.speech.open?.question).toBe("Ship it?");
	e.pick(e.speech.open!.id, 2);
	expect(await answer).toBe("Not yet");
});
test("an element can move into the one before it", () => {
	const doc = (html: string) => parseHTML(`<html><body>${html}</body></html>`).document;
	const old = doc(`<div data-r="1"></div><h1 data-r="2">Hi</h1><p data-r="3">x</p>`), h1 = old.querySelector("h1");
	sync(old.body, doc(`<div data-r="1"><h1 data-r="2">Hi</h1></div><p data-r="3">x</p>`).body);
	expect(old.body.innerHTML).toBe(`<div data-r="1"><h1 data-r="2">Hi</h1></div><p data-r="3">x</p>`);
	expect(old.querySelector("h1")).toBe(h1);
});
test("checks wait until he's finished, and stop if he starts again", async () => {
	const { e, hear } = await make(), ran: string[] = [];
	let release = () => {};
	e.whenQuiet("check", signal => new Promise<void>(ok => { ran.push("start"); release = ok; signal.addEventListener("abort", () => { ran.push("abort"); ok(); }); }));
	e.typed("red"); calls[0].end("css h1 { color: red }\nheard \"red\"\n"); await tick();
	expect(ran).toEqual([]);
	e.typed("done"); calls[1].end("finished\nheard \"done\"\n"); await tick(); await Bun.sleep(520);
	expect(ran).toEqual(["start"]);
	await hear(300); expect(ran).toEqual(["start", "abort"]);
	e.stop(); await hear(300, false); e.finish(); await tick(); release();
	expect(ran).toEqual(["start", "abort", "start"]);
});
test("a cancelled drag leaves nothing behind, and tuning what was said is one undo", async () => {
	const { e } = await make(), before = e.base;
	e.edit("d", "css h1 { color: red }", false); e.edit("d", "", true, "", { cancel: true }); await tick();
	expect(e.layers.length).toBe(0); expect(color(e)).toBe("black");
	e.typed("make it red"); calls[0].end("css h1 { color: red }\nheard \"make it red\"\n"); await tick();
	e.edit("a", "css h1 { color: pink }", true, "Amount", { join: true }); await tick();
	expect(color(e)).toBe("pink"); e.undo(); expect(e.base.css).toBe(before.css);
});
test("a gesture reaches Astra on the recording's clock", async () => {
	const { e, hear } = await make();
	await hear(960); e.gesture({ id: "g", what: "CIRCLED @3 a; @4 b", from: 600, to: 0, live: false });
	expect(e.pointing.text(0, 960 * 16)).toBe("0.4s to 1.0s CIRCLED @3 a; @4 b");
});

test("a Mac question answered on the page's own card still belongs to the Mac", async () => {
	for (const cancel of [true, false]) {
		const { e } = await make(), owner: { n?: number } = {}, before = e.base;
		e.typed("Which?", undefined, "over @1", owner);
		calls[0].end('ask "Which?"\noption "A"\noption "B"\n'); await tick();
		const asked = owner.n;
		e.pick(e.speech.open!.id, 2); // no pointer or owner: that's all the page sends
		expect(owner.n).not.toBe(asked); expect(owner.n).toBe(e.lastEdit);
		if (cancel) await e.stopMac();
		calls[1].end("css h1 { color: red }\n"); await tick();
		expect(calls[1].aborted).toBe(cancel);
		expect(color(e)).toBe(cancel ? "black" : "red");
		if (cancel) expect(e.base).toBe(before);
	}
});

test("a Mac choice with its own edits, clicked on the page after the first was committed, stays the Mac's to undo", async () => {
	const { SitePage } = await import("../server/apps/site.ts");
	const dir = await mkdtemp("/tmp/riff-choice-");
	await Bun.write(dir + "/index.html", "<h1>Hello</h1>");
	const site = new SitePage({ id: "test", root: dir, name: "local", origins: [] }, dir);
	const e = await Engine.create(dir, () => {}, undefined, site), owner: { n?: number } = {};
	calls = [];
	e.typed("red", undefined, "over @h1", owner); calls[0].end(ASK); await tick();
	const first = owner.n; expect(e.past.at(-1)?.n).toBe(first);
	e.pick(e.speech.open!.id, 2);
	expect(e.lastEdit).not.toBe(first); expect(owner.n).toBe(e.lastEdit);
	await e.stopMac(); site.close();
});
