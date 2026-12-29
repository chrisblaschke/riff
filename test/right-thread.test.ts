// What he says goes to the thread he means or nowhere. The model's own guess comes along in `guess`, and is often wrong here on purpose.
import { expect, test } from "bun:test";
import { goTo, homes, load, pick } from "../server/mac/places.ts";
import { aboutSend, corrects, meant, mixedSide, onlyWhere, Which } from "../server/mac/where.ts";
import { T3App } from "../server/t3/app.ts";
import { Unsure, Worker } from "../server/mac/worker.ts";

const signal = new AbortController().signal, HOUR = 3_600_000, now = Date.now();
const row = (id: string, title: string, project: string, more = {}) => ({ id, title, project, projectId: "p-" + project, env: "local", host: "", at: now - HOUR, ...more });
const rows = [
	row("menu", "Menu page", "Orchard", { group: "Fruit" }), row("map", "Delivery map", "Orchard", { group: "Fruit" }), row("dial", "Sundial", "Clock"),
	row("bill1", "Billing", "Shop"), row("bill2", "Billing", "Clock"),
	row("oldgarden", "Garden main", "Yard", { settled: true, at: now - 90 * 24 * HOUR }), row("beds", "Garden beds main list", "Yard", { group: "Garden" }), row("paths", "Garden paths main list", "Yard", { group: "Garden" }),
	row("invoices", "Old invoices", "Shop", { settled: true }), row("sky", "Weather radar", "Sky", { env: "mac", host: "mac" }),
	row("his", "Someone's kiln", "Kiln", { by: "Sam" }),
];
const spot = (id: string, more = {}) => { const r = rows.find(r => r.id === id); return { environmentId: r?.env ?? "local", threadId: id, title: r?.title ?? id, settled: false, sideChat: false, ...more }; };
type Seen = { then?: string | null; now?: string | null; main?: string; side?: boolean };

test("a visible Ax0s monorepo row beats monitoring for a spoken Access monorepo", async () => {
	const title = "Ax0s monorepo tidy-up";
	await load({ rows: [row("repo", title, "Ax0s"), row("fleet", "Ax0s uptime monitoring", "Ax0s")], pages: [], apps: ["Activity Monitor"], now });
	const sidebar = [`k81 button "${title}, Done, No project" [12,45 180x32]`];
	expect((await goTo("Good. Uh, go to the Access monorepo one.", { recent: [], sidebar }, signal))?.open?.name).toBe(title);
});

test("a visible thread mentioning System Settings doesn't hijack the app", async () => {
	const title = "System Settings permissions fix";
	await load({ rows: [row("perms", title, "Ax0s")], pages: [], apps: ["System Settings"], now });
	const sidebar = [`k81 button "${title}, Done, No project" [12,45 180x32]`];
	expect((await goTo("Open System Settings", { recent: [], sidebar }, signal))?.open?.kind).toBe("app");
});

async function setup() {
	await load({ rows, pages: [], apps: [], now });
	const sent: { to: string; text: string }[] = [], calls: any[] = [], queue = new Map<string, string>(), ran: any[] = [], cancelled = new Set<string>(), names = new Map<string, string>();
	let n = 0, busy = false, lose = "", read = false, down = false; let gate: Promise<void> | undefined;
	const t3 = { async call(name: string, a: any): Promise<any> {
		calls.push({ name, ...a });
		if (name === "t3_thread_read" && down) throw Error("T3 is restarting");
		if (name === "t3_thread_read") return { thread: { title: names.get(a.threadId) ?? rows.find(r => r.id === a.threadId)?.title ?? "New one", latestRunId: undefined }, items: lose === "nowhere" ? [] : sent.map((s, i) => ({ type: "user_message", text: s.text, runId: "r" + i })), recentRuns: [...cancelled].map(runId => ({ runId, status: "cancelled" })) };
		if (name === "t3_thread_wait") return new Promise(() => {});
		if (name === "t3_project_list") return { projects: [{ id: "root", workspaceRoot: process.env.RIFF_WORKER_ROOT ?? process.env.HOME }] };
		if (name === "t3_thread_list") return a.clientRequestId ? { threads: a.environmentId === "mac" && sent.length ? [{ threadId: "far1" }] : [] } : { threads: [{ group: { id: "g", name: "Garden", icon: "leaf" } }] };
		if (name === "t3_queue") {
			if (a.action === "list") return { items: [...queue].filter(([, t]) => t === a.threadId).map(([queuedRunId]) => ({ queuedRunId })) };
			if (down) throw Error("T3 is restarting"); if (read || !queue.has(a.queuedRunId)) throw Error("The queued message was not found."); queue.delete(a.queuedRunId); cancelled.add(a.queuedRunId); return {};
		}
		if (name === "t3_thread_launch" || name === "t3_thread_send") {
			await gate; if (lose === "nowhere") throw Error("lost");
			const threadId = a.threadId ?? "new" + ++n, runId = "r" + sent.length; sent.push({ to: a.threadId ? threadId : `new:${a.projectId}`, text: a.message });
			if (lose === "reply") { lose = ""; throw Error("lost"); }
			if (busy) queue.set(runId, threadId);
			return { threadId, runId, messageId: "m" + runId, delivery: busy ? "queued" : "started", link: `t3-thread://v2/local/${threadId}` };
		}
		return {};
	} };
	const worker = new Worker({ t3, pending: async () => undefined } as any, null, 5, [1]);
	let at: any = undefined, code = "";
	worker.app = { state: async () => at, run: async (id, more) => { if (code) return { ok: false, code, message: "No." }; ran.push({ id, ...more }); return { ok: true }; } };
	const say = async (words: string, { guess, into, seen, shown, shownThen, opened, note, redirect, to, page }: { page?: string; guess?: string; into?: string; seen?: Seen; shown?: string; shownThen?: string; opened?: string; note?: string; redirect?: boolean; to?: any } = {}) => {
		const view = (id?: string | null) => id === undefined ? undefined : { focused: true, thread: id === null ? null : spot(id, { sideChat: !!seen!.side }), main: seen!.main ? spot(seen!.main) : id === null ? null : spot(id) };
		at = view(seen?.now ?? seen?.then); const had = sent.length, chats = ran.length;
		try {
			await worker.start(words, {}, signal, note, { page, thread: guess, into, shown, shownThen, opened: opened && `t3-thread://v2/local/${opened}`, redirect, to, seen: async () => ({ then: view(seen?.then) as any, now: view(seen?.now ?? seen?.then) as any }) });
			return ran.length > chats ? "side:" + ran.at(-1).thread.threadId : sent.slice(had).map(s => s.to).join();
		} catch (e) {
			expect(sent.length).toBe(had); // asked, so nothing may have gone
			return e instanceof Which ? "ask:" + e.choices.map(c => "thread" in c.to ? c.to.thread.threadId : "side" in c.to ? "side " + c.to.side.threadId : "fresh" in c.to ? c.to.fresh.group ?? c.to.fresh.project : "").join() : e instanceof Unsure ? "unsure" : "told";
		}
	};
	return { worker, say, sent, calls, ran, names, queue, set: (o: { busy?: boolean; lose?: string; read?: boolean; code?: string; down?: boolean; gate?: Promise<void> }) => { down = o.down ?? down; gate = o.gate; busy = o.busy ?? busy; lose = o.lose ?? lose; read = o.read ?? read; code = o.code ?? code; } };
}

type Case = [says: string, from: Parameters<Awaited<ReturnType<typeof setup>>["say"]>[1], goes: string];
const CASES: Case[] = [
	// the one selected in T3
	["Put this in this thread.", { guess: "Sundial", seen: { then: "menu" } }, "menu"],
	["Reply in the thread I have selected that it looks good.", { guess: "Sundial", seen: { then: "map" } }, "map"],
	["Tell this thread to use blue.", { seen: { then: "bill2" } }, "bill2"], // duplicate titles are no problem by id
	["Tell this thread to use blue.", { shown: "Billing" }, "ask:bill1,bill2"], // an older T3 shows only the title
	["Tell this thread to use blue.", { shown: "Billing", opened: "bill1" }, "ask:bill1,bill2"], // opened it, but he may have moved on since
	["Tell this thread to use blue.", { shown: "Menu page", shownThen: "Menu page" }, "menu"],
	["Tell this thread to use blue.", { shown: "Menu page", shownThen: "Sundial" }, "ask:dial,menu"],
	["Tell this thread to use blue.", { shown: "Nothing in the list" }, "told"],
	["Tell this thread to use blue.", {}, "told"],
	["Tell this thread to use blue.", { opened: "dial" }, "ask:dial"],
	["Tell this thread to use blue.", { seen: { then: "menu", now: "dial" } }, "ask:menu,dial"], // he switched while talking
	["Tell this thread to use blue.", { seen: { then: null } }, "told"], // a draft
	["Put it in this thread.", { seen: { then: "sky" } }, "sky"], // on another machine
	["Put it in this thread.", { seen: { then: "chat", side: true, main: "menu" } }, "chat"],
	["Send that to the main thread.", { guess: "Garden main", seen: { then: "chat", side: true, main: "menu" } }, "menu"],
	// a new one is never an existing one
	["Start a new thread in Orchard and fix the hours.", { guess: "Menu page", seen: { then: "dial" } }, "new:p-Orchard"],
	["Start a new thread in the Garden group about watering.", { guess: "Garden beds main list" }, "new:p-Yard"],
	["Open a fresh thread and look into the gears.", { guess: "Sundial", seen: { then: "dial" } }, "new:p-Clock"],
	["Start a new Sundial thread.", { guess: "Sundial", seen: { then: "dial" } }, "new:p-Clock"],
	["Start a new thread in Greenhouse.", { guess: "Garden beds main list" }, "told"],
	["Start a thread in that group that finds the leak.", { guess: "Garden beds main list", into: "Garden" }, "new:p-Yard"],
	["Start a thread in that group that finds the leak.", { guess: "Garden beds main list" }, "told"],
	["Make the header bigger in this one.", { seen: { then: "menu" } }, "new:root"], // a page, not a thread: Riff's own worker takes it
	["Start a new thread.", { guess: "Sundial" }, "new:root"],
	["Have a new agent look at the invoices.", { guess: "Old invoices", into: "Shop" }, "new:p-Shop"],
	["Start a new thread in Sky.", {}, "new:p-Sky"],
	// a side chat is T3's own, never a message to the thread
	["Open a side chat and ask why this is slow.", { guess: "Menu page", seen: { then: "menu" } }, "side:menu"],
	["Start a side chat to this one and ask that.", { guess: "Menu page", note: "Why are the hours wrong?", seen: { then: "menu" } }, "side:menu"],
	["Start a side chat to this one and ask that.", { guess: "Menu page", seen: { then: "menu" } }, "told"],
	["Open a side chat and ask why this is slow.", { guess: "Menu page", shown: "Menu page" }, "told"], // an older T3
	["Open a side chat and ask why this is slow.", { seen: { then: "menu", now: "dial" } }, "ask:side menu,side dial"],
	// by name
	["Tell the Sundial thread to use blue.", { guess: "Menu page" }, "ask:dial,menu"],
	["Tell the Sundial thread to use blue.", { guess: "Sundial", seen: { then: "menu" } }, "dial"],
	["Tell the Billing thread to add tax.", { guess: "Billing" }, "ask:bill1,bill2"],
	["Not this thread, the Sundial thread.", { guess: "here", seen: { then: "menu" } }, "dial"],
	["No, the Sundial thread.", { guess: "Menu page", redirect: false }, "ask:dial,menu"],
	["Don't put it in this thread, start a new one. A new thread in Clock.", { guess: "here", seen: { then: "menu" } }, "new:p-Clock"],
	["Tell the Garden main thread to add mulch.", {}, "ask:beds,oldgarden"], // a settled one's whole name, with live ones that fit too
	["Tell the old invoices thread to check March.", {}, "invoices"], // settled, but nothing else fits
	["Tell the Garden thread to add mulch.", {}, "ask:beds,paths"], // the settled one isn't offered
	["Tell the main Sundial thread to stop ticking.", {}, "dial"],
	["Tell the kiln thread to cool down.", {}, "told"], // a teammate's
	["Tell the Greenhouse thread to open a window.", {}, "told"],
	["Tell the Greenhouse thread to open a window.", { guess: "Sundial" }, "ask:dial"], // the brain's guess needs his yes
	["Tell the kiln thread to cool down.", { guess: "Sundial" }, "ask:dial"],
	["Tell the main Sundial thread to stop ticking.", { guess: "Menu page" }, "ask:dial,menu"],
	["Start a thread about that.", { guess: "Sundial", seen: { then: "dial" } }, "new:p-Clock"],
	["Create a thread in Orchard for this.", { guess: "Menu page" }, "new:p-Orchard"],
	["Start a new thread in the project.", { guess: "Menu page" }, "told"], // which one?
	["Start a new thread in the group.", { guess: "Menu page", into: "group" }, "told"],
	["Tell this thread to use blue.", { shown: "Sundial", shownThen: "Billing" }, "ask:bill1,bill2,dial"],
	["Tell the Sundial thread to start a new thread for the gears.", { guess: "new" }, "dial"],
	["What do you think of the colors?", { guess: "Sundial" }, "dial"], // his words don't say, so the model's reading stands
];
test(`${CASES.length} requests: each goes where he said, or he's asked`, async () => {
	const got = []; for (const [words, from] of CASES) got.push([words, from, await (await setup()).say(words, from)]);
	expect(got).toEqual(CASES);
});

test("one project on two machines: here comes first when he's on neither", async () => {
	await load({ rows: [row("a", "Far", "Kite", { env: "mac", host: "mac", at: now }), row("b", "Near", "Kite")], pages: [], apps: [], now });
	const near = { host: "hub", environmentId: "third", projectId: "p-Other", project: "Other", root: "/other", threadId: "c", title: "Elsewhere" };
	expect(homes("Kite", near).map(h => h.host)).toEqual([""]);
});
test("a renamed thread is still found by what T3 says he's on, and its receipt has the new name", async () => {
	const { say, names, worker } = await setup(); names.set("menu", "Lunch page"); expect(await say("Tell this thread to use blue.", { seen: { then: "menu" } })).toBe("menu");
	expect((await worker.whereSent()).say).toContain("Lunch page");
});
test("his choice gets the words he said, exactly once", async () => {
	const { worker, sent } = await setup(); let which!: Which;
	await worker.start("Tell the Billing thread to add tax.", {}, signal, undefined, {}).catch(e => { which = e; });
	expect(which.choices.map(c => c.label)).toEqual(["Billing (Shop)", "Billing (Clock)"]);
	await worker.start("Tell the Billing thread to add tax.", {}, signal, undefined, { to: which.choices[1].to });
	expect(sent.map(s => s.to)).toEqual(["bill2"]); expect(sent[0].text).toContain("add tax");
});
test("a new thread joins the group he named, and what he says next to it goes there", async () => {
	const { say, calls, sent } = await setup(); await say("Start a new thread in the Garden group about watering."); await Bun.sleep(1);
	expect(calls.find(c => c.name === "t3_thread_group")).toMatchObject({ threadId: "new1", action: "group", group: { id: "g", name: "Garden", icon: "leaf" } });
	expect(await say("And use a timer.", { guess: "last" })).toBe("new1"); expect(sent).toHaveLength(2);
});

test("a correction before it's read takes the first one back", async () => {
	const a = await setup(); a.set({ busy: true });
	await a.say("Tell this thread to use blue.", { seen: { then: "menu" } });
	expect(await a.say("No, I said use green.", { guess: "last" })).toBe("menu"); // the same thread, put right
	expect(a.queue.size).toBe(1); expect(a.sent.at(-1)!.text).toContain("use green"); expect(a.sent.at(-1)!.text).toContain("use blue");
	expect(await a.say("Send that to the Sundial thread.", { guess: "Sundial" })).toBe("dial"); // another thread
	expect([...a.queue.values()]).toEqual(["dial"]);
	expect(await a.say("No, I meant start a side chat and ask that.", { note: "Should it be green?", seen: { then: "menu" } })).toBe("side:menu"); // the misheard side chat
	expect(a.queue.size).toBe(0); expect(a.ran).toEqual([{ id: "slash:btw", text: "Should it be green?", thread: { environmentId: "local", threadId: "menu" } }]);
});
test("once it's been read, a correction is a message like any other, and something new withdraws nothing", async () => {
	const a = await setup(); a.set({ busy: true }); await a.say("Tell the Sundial thread to use blue.");
	expect(await a.say("Tell the Menu thread to use red.")).toBe("menu"); expect(a.queue.size).toBe(2);
	expect(await a.say("No, tell the Sundial thread to tick faster.")).toBe("dial"); expect(a.queue.size).toBe(3); // "no" to something else: the last one was to another thread
	a.set({ read: true }); expect(await a.say("No, I said slower.", { guess: "last" })).toBe("dial"); expect(a.sent.at(-1)!.text).not.toContain("faster");
});
test("he was misheard: it's for the same thread, whatever site or guess is there, and nothing unrelated is taken back", async () => {
	const site = "https://orchard.test/", a = await setup(); await a.say("Tell the Menu thread to add salt.", { page: site }); a.set({ busy: true });
	await a.say("Tell the Sundial thread to use blue.");
	expect(await a.say("No, I said use green.", { page: site, guess: "Menu page" })).toBe("dial"); expect([...a.queue.values()]).toEqual(["dial"]); expect(a.sent.at(-1)!.text).toContain("use blue");
	expect(await a.say("Put this in the Menu thread.")).toBe("menu"); expect(await a.say("Send this to the Delivery map thread.")).toBe("map"); expect([...a.queue.values()]).toEqual(["dial", "menu", "map"]); // what he's looking at, not the last message
	expect(await a.say("No, wrong thread.", { page: site })).toBe("told"); expect([...a.queue.values()]).toEqual(["dial", "menu"]);
});
test("asked where a redirected one goes, his pick still has its note, screen and picture", async () => {
	const a = await setup(); await a.worker.start("Make it like this.", { pointer: "there" }, signal, "The lunch hours", { thread: "Sundial", jpeg: "pic" }); let which!: Which;
	await a.worker.start("No, the Billing thread.", {}, signal, undefined, { redirect: true }).catch(e => { which = e; });
	expect(which.held).toMatchObject({ note: "The lunch hours", data: { pointer: "there" }, jpeg: "pic" }); expect(which.held!.words).toContain("Make it like this.");
});
test("taking back one that's still on its way stops exactly that one", async () => {
	const a = await setup(); await a.say("Tell the Menu thread to add salt."); const hold = Promise.withResolvers<void>(); a.set({ gate: hold.promise });
	const going = a.worker.start("Start a new thread in Clock about gears.", {}, signal, undefined, {}).catch(e => e.name); await Bun.sleep(5);
	expect(await a.worker.takeBack()).toContain("told to stop"); hold.resolve(); expect(await going).toBe("AbortError"); await Bun.sleep(5);
	expect(a.worker.sends.last).toMatchObject({ kind: "new", state: "back" }); expect(a.calls.filter(c => c.name === "t3_thread_interrupt").map(c => [c.threadId, c.runId])).toEqual([["new1", "r1"]]);
	expect((await a.worker.whereSent()).say).toContain("taken back"); expect(a.worker.runFor("menu")).toBe("r0"); // the other one goes on
});
test("a new thread on another machine whose answer was lost is found there, and only once", async () => {
	const a = await setup(); a.set({ lose: "reply" }); await a.say("Start a new thread in Sky."); expect(a.sent).toHaveLength(1); expect(a.worker.sends.last).toMatchObject({ kind: "new", state: "sent", threadId: "far1", environmentId: "mac" });
	const b = await setup(); b.set({ lose: "nowhere" }); expect(await b.say("Start a new thread in Sky.")).toBe("unsure"); await b.worker.takeBack(); expect(b.worker.sends.last!.state).toBe("back");
});
test("when T3 can't answer, nothing is called read or taken back", async () => {
	const a = await setup(); a.set({ busy: true }); await a.say("Tell the Sundial thread to use blue."); a.set({ down: true });
	expect(await a.worker.takeBack()).toContain("Try again"); expect(await a.say("Send that to the Menu thread.")).toBe("told"); a.set({ down: false });
	expect((await a.worker.whereSent()).say).toContain("hasn’t been read"); expect(await a.worker.takeBack()).toContain("never read it");
	await a.say("Tell the Sundial thread to use red."); a.set({ busy: false }); await a.say("Tell the Menu thread to use red."); a.worker.stop(); expect((await a.worker.whereSent()).say).toBe("It was for “Menu page”, but it was stopped.");
});
test("a redirect waits for T3 to say whether the wrong one was read", async () => {
	const a = await setup(); a.set({ busy: true }); await a.say("Tell the Sundial thread to use blue."); a.set({ down: true });
	for (const words of ["No, the Menu thread.", "No, the Billing thread."]) await expect(a.worker.start(words, {}, signal, undefined, { redirect: true })).rejects.toThrow(/T3 didn't answer/);
	expect(a.worker.sends.last).toMatchObject({ threadId: "dial", state: "sent" }); expect(a.sent).toHaveLength(1); a.set({ down: false });
	expect(await a.say("No, the Menu thread.", { redirect: true })).toBe("menu"); expect([...a.queue.values()]).toEqual(["menu"]);
});
test("interrupted while T3's answer was lost, it's still unsure, and one he took back is still stopped", async () => {
	for (const back of [false, true]) {
		const a = await setup(), hold = Promise.withResolvers<void>(), cut = new AbortController(); a.set({ gate: hold.promise, lose: "reply" });
		const going = a.worker.start("Start a new thread in Sky about rain.", {}, cut.signal, undefined, {}).catch(e => e.name); await Bun.sleep(5);
		if (back) await a.worker.takeBack(); a.set({ down: true }); cut.abort(); hold.resolve(); expect(await going).toBe("AbortError"); await Bun.sleep(5);
		expect(a.worker.sends.last?.state).toBe(back ? "back" : "unsure"); a.set({ down: false }); a.worker.told(); a.worker.resume(); await Bun.sleep(10);
		expect(a.calls.filter(c => c.name === "t3_thread_interrupt").map(c => [c.threadId, c.runId])).toEqual(back ? [["far1", "r0"]] : []);
		expect(a.sent).toHaveLength(1); if (!back) expect(a.worker.sends.last).toMatchObject({ state: "sent", threadId: "far1" });
	}
});
test("correcting one that never reached a thread asks which, and doesn't call it a side chat", async () => {
	const a = await setup(), hold = Promise.withResolvers<void>(), cut = new AbortController(); a.set({ gate: hold.promise, lose: "nowhere" });
	const going = a.worker.start("Start a new thread in Clock about gears.", {}, cut.signal, undefined, {}).catch(e => e.name); await Bun.sleep(5);
	await a.worker.takeBack(); cut.abort(); hold.resolve(); expect(await going).toBe("AbortError");
	await expect(a.worker.start("No, I said springs.", {}, signal, undefined, {})).rejects.toThrow(/never reached a thread/);
});
test("a Mac with no T3 socket is asked once, not on every request", async () => {
	for (const answer of [async () => undefined, async () => { throw Error("late"); }, async () => ({ ok: false, code: "nope" })]) {
		let n = 0; const app = new T3App(() => { n++; return answer(); }); for (let i = 0; i < 3; i++) expect(await app.state()).toBeUndefined(); expect(n).toBe(1);
	}
});
test("something else sent right after leaves the first one in line", async () => {
	const a = await setup(); a.set({ busy: true }); await a.say("Tell the Sundial thread to use blue.");
	expect(await a.say("Send that to the Menu thread too.", { guess: "Menu page" })).toBe("menu"); expect(await a.say("Tell the Delivery map thread to use blue instead.")).toBe("map");
	expect(await a.say("Start a side chat and ask that.", { note: "Is it slow?", seen: { then: "dial" } })).toBe("side:dial"); expect([...a.queue.values()]).toEqual(["dial", "menu", "map"]);
});
test("asked which after a wrong send, the wrong one is already out of the line", async () => {
	const a = await setup(); a.set({ busy: true }); await a.say("Tell the Sundial thread to add tax.");
	expect(await a.say("Not that thread, send it to the Billing thread.")).toBe("ask:bill1,bill2"); expect(a.queue.size).toBe(0);
});
test("a lost reply is looked up, never sent twice", async () => {
	const a = await setup(); a.set({ lose: "reply" }); expect(await a.say("Tell the Sundial thread to use blue.")).toBe("dial"); expect(a.worker.sends.last).toMatchObject({ state: "sent", threadId: "dial", runId: "r0" });
	const b = await setup(); b.set({ lose: "nowhere" }); expect(await b.say("Tell the Sundial thread to use blue.")).toBe("unsure"); expect((await b.worker.whereSent()).say).toContain("never confirmed");
	const c = await setup(); c.set({ code: "lost" }); expect(await c.say("Open a side chat and ask why this is slow.", { seen: { then: "menu" } })).toBe("unsure"); expect(c.sent).toEqual([]);
	c.set({ code: "thread-changed" }); expect(await c.say("Open a side chat and ask why this is slow.", { seen: { then: "menu" } })).toBe("told"); expect(c.sent).toEqual([]);
});
test("where it went and taking it back come from what T3 said, even for what came in while he wasn't listening", async () => {
	const a = await setup(); expect((await a.worker.whereSent()).say).toBe("I haven’t sent anything yet."); a.set({ busy: true });
	await a.say("Tell the Sundial thread to use blue."); expect(a.worker.sends.last).toMatchObject({ kind: "thread", title: "Sundial", threadId: "dial", runId: "r0", messageId: "mr0", delivery: "queued" });
	expect(await a.worker.whereSent()).toEqual({ say: "To “Sundial”. It’s waiting in line there and hasn’t been read yet.", link: "t3-thread://v2/local/dial" });
	expect(await a.worker.takeBack()).toBe("Taken back. “Sundial” never read it."); expect(a.queue.size).toBe(0); expect(await a.worker.takeBack()).toBe("There’s nothing to take back.");
	a.set({ busy: false }); await a.say("Tell the Menu thread to use red."); expect(await a.worker.takeBack()).toContain("I told it to stop"); expect(a.calls.findLast(c => c.name === "t3_thread_interrupt")).toMatchObject({ threadId: "menu", runId: "r1" });
});

test("his words, by themselves", () => {
	expect(meant("Can you open a side chat on the Sundial thread and ask it why it ticks?")).toEqual({ to: "side", on: "Sundial", ask: "why it ticks?" });
	for (const s of ["the right project", "the right one", "the correct group"]) expect(meant(`Start a new thread in ${s}.`)).toEqual({ to: "new", vague: true });
	expect(meant("Tell the Menu thread to open a side chat.")).toEqual({ to: "named", name: "Menu" });
	for (const s of ["Ask a new agent to check the invoices", "Tell a new thread to fix the hours", "Get a fresh thread to look into it"]) expect(meant(s)?.to).toBe("new");
	for (const s of ["Tell this thread to start a new thread for the gears", "Tell this thread to open a side chat"]) expect(meant(s)).toEqual({ to: "here" });
	expect(["Send it to the Sundial thread.", "Garden paths thread", "Put it in Billing", "Garden group"].map(onlyWhere)).toEqual(["Sundial", "Garden paths", "Billing", undefined]);
	for (const s of ["Make the header blue in the Sundial thread", "Send it to the Sundial thread and make it blue", "Use the Sundial thread to fix the login", "Start a new Clock thread", "Put it in a new Clock thread", "Open a side chat on the Sundial thread", "Make it blue"]) expect(onlyWhere(s)).toBeUndefined();
	for (const s of ["Ask why it's slow in a side chat, actually never mind", "Ask why it's slow in a side chat and then open Chrome", "Open Chrome and open a side chat and ask why it's slow"]) expect(mixedSide(s)).toBe(true);
	for (const s of ["Open a side chat and ask why it's slow", "Open a side chat on the Sundial thread and then ask it why it ticks", "Ask why it's slow in a side chat"]) expect(mixedSide(s)).toBe(false);
	expect(pick("Garden group", ["Garden group", "Garden project"].map((name, i) => ({ kind: "thread", id: String(i), name })))?.name).toBe("Garden group");
	expect(meant("Don't start a new thread, tell the Menu thread to do it.")).toEqual({ to: "named", name: "Menu" });
	expect(meant("What did the new thread say?")).toBeUndefined(); expect(meant("Make the header blue.")).toBeUndefined();
	expect(["Where did that go?", "Riff, which thread did you send that to?", "Did it go through?"].map(aboutSend)).toEqual(["where", "where", "where"]);
	expect(["Open it.", "Take that back.", "Don't send that!", "Open the door.", "Take that back to the shop"].map(aboutSend)).toEqual(["open", "undo", "undo", undefined, undefined]);
	expect(["No, green.", "No problem.", "Actually, also add tax.", "Put in what I said about tax.", "It's not the blue one."].map(corrects)).toEqual(["maybe", undefined, undefined, undefined, undefined]);
	expect(["No, I said green.", "Wrong thread.", "Not this thread, the Menu thread."].map(corrects)).toEqual(["words", "place", "place"]);
});
test("reopening one he half names finds the ones he's still on", async () => {
	await setup(); const open = async (s: string) => { const r = await goTo(s, { recent: [] }, signal); return r?.open?.name ?? r?.ties?.map(t => t.name); };
	expect(await open("Reopen the Garden main thread")).toEqual(["Garden beds main list", "Garden paths main list", "Garden main"]);
	expect(await open("Open the old invoices thread")).toBe("Old invoices");
});
test("a helper's thread in front of him is the one he names, before one in the list that only sounds like it", async () => {
	const { worker, sent } = await setup(), now = { focused: true, thread: { environmentId: "local", threadId: "helper", title: "Sundial menu helper" } } as any, seen = async () => ({ then: now, now });
	worker.app = { state: async () => now, run: async () => ({ ok: true }) } as any;
	await worker.start("Tell the Sundial menu helper thread to listen to it too.", {}, signal, undefined, { thread: "Sundial", seen });
	expect(sent.at(-1)!.to).toBe("helper");
	expect(await worker.report("sundial menu helper", { seen }).then(() => "read", e => e.message)).not.toContain("Ask which");
});
