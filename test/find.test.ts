// Finding past work: a teammate's thread he describes by ear, and facts that are only in a tool's output or a helper's thread.
import { expect, test } from "bun:test";
import { discussion, goTo, load, type Row } from "../server/mac/places.ts";
import { Worker } from "../server/mac/worker.ts";
import { T3App } from "../server/t3/app.ts";
import { findThreads, pastWork } from "../server/t3/find.ts";
import { remembers } from "../server/memory.ts";
import { readAhead, within } from "../server/t3/within.ts";

const signal = new AbortController().signal, DAY = 86_400_000, now = Date.now(), rik = { id: "rik", name: "Rik Marlow" };
const row = (id: string, title: string, project: string, created: number, at: number, more: Partial<Row> = {}): Row => ({ id, title, project, env: "local", host: "", created: now - created * DAY, at: now - at * DAY, ...more });
const his = { by: rik.name, person: rik };
// "Dodo" was heard; the titles say otherwise. The pinned one he's always in is older than the one he started last.
const rows = [row("mine", "Dodo submarine game notes", "Games", 1, 0), row("old", "DUDU28 submarine rebuild", "Games", 9, 0, his), row("new", "DUDU28 submarine maps", "Games", 2, 1, his), row("kiln", "Kiln schedule", "Pottery", 3, 3, his)];
const none = async (name: string) => name === "t3_thread_search" ? { matches: [] } : {};
const ask = "Open Rick's thread on the Dodo cold war submarine game, the most recent one.";

test("a teammate's thread is found by a near name and a misspelled title, and the newest is the last one started", async () => {
	await load({ rows, pages: [], apps: [], now });
	expect(await goTo(ask, { recent: [] }, signal)).toBeUndefined(); // his own look-alike isn't opened in its place
	const got = await findThreads(none, {}, { query: "dodo submarine", who: "Rick", sort: "created" }, signal);
	expect(got.sure?.thread).toMatchObject({ threadId: "new", by: "Rik Marlow" }); expect(got.matches.map(m => m.thread.threadId)).toEqual(["new", "old"]); expect(got.newest.map(m => m.title)).toEqual(["Kiln schedule"]);
	expect(got.notes.join()).toContain("T3's own sidebar or Search");
	expect((await findThreads(none, {}, { query: "dodo submarine", who: "Rick", sort: "active" }, signal)).sure?.thread.threadId).toBe("old");
	expect((await findThreads(none, {}, { query: "submarine" }, signal)).matches.map(m => m.title)).toEqual(["Dodo submarine game notes"]); // nobody named, so only his
});
test("the newest is found among many that match equally well, and a teammate's isn't looked for among his own", async () => {
	await load({ rows: Array.from({ length: 15 }, (_, i) => row("k" + i, "Kiln notes", "Pottery", i + 1, i ? 0 : 9, i ? {} : { settled: true })), pages: [], apps: [], now });
	expect((await findThreads(none, {}, { query: "kiln notes", sort: "created" }, signal)).sure?.thread.threadId).toBe("k0");
	await load({ rows, pages: [], apps: [], now });
	expect(discussion("Open the thread from Rick about submarines")).toBeUndefined(); expect(discussion("Open the thread about submarines")).toBeTruthy();
});
test("one only his T3 window can reach is found there, whatever it's called, and an older T3 still says what's in front", async () => {
	await load({ rows, pages: [], apps: [], now }); const asked: any[] = [], opened: any[] = [];
	const app = new T3App(async line => { const m = JSON.parse(line); asked.push(m);
		if (m.type === "open-thread") { opened.push(m.threadId); return { ok: true }; }
		return { ok: true, threads: [{ environmentId: "far", threadId: "far1", title: "DODA battle tuning", project: "Submarines", host: "rik-laptop", owner: { personId: "rik", displayName: "Rik Marlow" }, createdAt: new Date(now - DAY / 24).toISOString(), updatedAt: new Date(now - DAY / 24).toISOString(), status: "idle", settled: false, archived: false }] }; });
	const got = await findThreads(none, app, { query: "dodo submarine | cold war submarines", who: "Rick", sort: "created" }, signal);
	expect(asked[0]).toMatchObject({ person: "rik", order: "created" }); expect(got.sure?.thread).toMatchObject({ threadId: "far1", environmentId: "far", app: true, by: "Rik Marlow" }); expect(got.notes).toEqual([]);
	expect(await app.openThread(got.sure!.thread as any)).toBe(true); expect(opened).toEqual(["far1"]);
	const nobody = await findThreads(none, { threads: async () => [{ environmentId: "far", threadId: "far2", title: "Submarine sketches" }] }, { query: "submarine sketches", who: "Rick" }, signal); // T3 can't tell whose it is
	expect(nobody.matches[0]).toMatchObject({ owner: "unknown", thread: { threadId: "far2", by: "someone else" } });
	let n = 0; const old = new T3App(async line => { const { type } = JSON.parse(line); if (type === "ui-state") return { ok: true, state: { focused: true, thread: null, main: null } as any }; n++; return { ok: false, code: "invalid-request" }; });
	for (let i = 0; i < 2; i++) expect(await old.threads({})).toBeUndefined(); expect(n).toBe(1); expect((await old.state())?.focused).toBe(true);
});
test("nothing is ever sent into a teammate's thread that was found or opened", async () => {
	await load({ rows, pages: [], apps: [], now }); const sent: string[] = [];
	const worker = new Worker({ t3: { call: async (name: string) => { if (/send|launch/.test(name)) sent.push(name); return { thread: {}, items: [], projects: [] }; } }, pending: async () => undefined } as any, null, 5, [1]);
	const { sure } = await findThreads(none, {}, { query: "submarine maps", who: "Rick", sort: "created" }, signal); worker.history.remember("h1", sure!.thread);
	await expect(worker.start("Add a harbor.", {}, signal, undefined, { thread: "h1" })).rejects.toThrow("Rik Marlow's");
	worker.app = { state: async () => ({ thread: { environmentId: "local", threadId: "new", title: "DUDU28 submarine maps" } }) as any, run: async id => { sent.push(id); return { ok: true }; } };
	await expect(worker.start("Tell this thread to add a harbor.", {}, signal, undefined, { thread: "here", seen: async () => ({ now: await worker.app.state(), then: await worker.app.state() }) })).rejects.toThrow("Rik Marlow's");
	// Nor a side chat, nor one on a machine that has none of his.
	const front = (environmentId: string, threadId: string) => async () => { const now = { thread: { environmentId, threadId, title: "Harbor" } } as any; worker.app.state = async () => now; return { now, then: now }; };
	await expect(worker.start("Open a side chat and ask why this is slow.", {}, signal, undefined, { thread: "side", seen: front("local", "new") })).rejects.toThrow("Rik Marlow's");
	for (const words of ["Open a side chat and ask why this is slow.", "Tell this thread to add a harbor."]) await expect(worker.start(words, {}, signal, undefined, { thread: "here", seen: front("far", "x") })).rejects.toThrow("someone else's");
	expect(sent).toEqual([]);
});
test("a fact only in a tool's output, or only in a helper's thread, is found from the thread in front, but not in a fork", async () => {
	const step = (id: string) => ({ type: "subagent", title: id, text: "Look into it.", subagentId: "node:delegated-task:" + id, position: 2 });
	const threads: Record<string, any> = {
		top: { thread: { title: "Greenhouse", startedBy: { personId: "me" } }, items: [{ type: "user_message", text: "Check the greenhouse.", position: 0 }, { type: "command_execution", title: "sensors", text: "$ sensors\nvent relay stuck at 41 percent", position: 1 }, step("vents"), { ...step("copy"), position: 3 }] },
		"thread:delegated-task:vents": { thread: { title: "Vent helper", parentThreadId: "top", relationshipToParent: "subagent", startedBy: { personId: "me" } }, items: [{ type: "assistant_message", text: "The hinge is brass, size nine.", position: 0 }] },
		"thread:delegated-task:copy": { thread: { title: "Copy", parentThreadId: "top", relationshipToParent: "fork", startedBy: { personId: "me" } }, items: [{ type: "assistant_message", text: "The brass hinge is size four.", position: 0 }] },
	};
	const read = async (_: string, a: any) => threads[a.threadId], find = async (q: string) => (await within(read, { threadId: "top" }, q, signal)).found.map((f: any) => f.text);
	expect((await find("vent relay percent"))[0]).toContain("41 percent"); expect(await find("brass hinge size")).toEqual(["The hinge is brass, size nine."]);
});

test("giving up on a slow thread stops its reads and starts no more, but not what was started ahead of the question", async () => {
	const go = async (threadId: string, ahead: boolean) => {
		const stop = new AbortController(), asked: string[] = []; let stopped = 0;
		const slow = (_: string, a: any, s?: AbortSignal) => new Promise<any>((ok, no) => {
			asked.push(a.threadId); s?.addEventListener("abort", () => { if (a.threadId !== threadId) stopped++; no(s.reason); }, { once: true });
			setTimeout(ok, 30, { thread: { title: a.threadId, status: "completed", parentThreadId: a.threadId === threadId ? undefined : threadId }, earlierPosition: 0, items: a.threadId === threadId ? Array.from({ length: 7 }, (_, n) => ({ position: n, type: "subagent", title: "Look", text: "x", updatedAt: "1", subagentId: `node:delegated-task:${n}` })) : [] });
		});
		if (ahead) readAhead(slow, { threadId });
		const got = within(slow, { threadId }, "budget", stop.signal).catch(e => e.name); setTimeout(() => stop.abort(), 45);
		expect(await got).toBe("AbortError"); await Bun.sleep(120);
		return { helpers: asked.filter(t => t !== threadId).length, stopped };
	};
	expect(await go("slow1", false)).toEqual({ helpers: 5, stopped: 5 }); // the two still in line never start
	expect((await go("slow2", true)).helpers).toBeGreaterThanOrEqual(7);
});
test("asked only for his newest thread, there's one, and for the newest on something, the newest of those", async () => {
	await load({ rows, pages: [], apps: [], now });
	for (const s of ["What's my newest thread?", "What threads do I have?", "What was the last thread I started?"]) { const a = pastWork(s)?.find(x => x.name === "threads")?.args as any; expect([s, (await findThreads(none, {}, a, signal)).matches[0]?.thread.threadId]).toEqual([s, "mine"]); }
	expect(pastWork("What's the newest kiln thread?")).toEqual([{ name: "threads", args: { query: "What's the newest kiln thread", sort: "created" } }]);
});
test("a question about past work is only looked up ahead when it's whole, and a capital isn't a project by itself", () => {
	const of = (s: string) => pastWork(s)?.find(x => x.name === "memory")?.args as any;
	for (const s of ["Why did we", "Do you remember", "Why did we pick the", "Why did we pick that glaze, never mind"]) expect([s, pastWork(s)]).toEqual([s, undefined]);
	expect(pastWork("Why did we pick the green glaze?")).toBeTruthy();
	if (remembers) for (const [s, p] of [["What project memory do we have about glazes?"], ["What's in our memory about OAuth and login?"], ["What does Kiln's project memory say about glazes?", "Kiln"], ["Look in Kiln project memory, why was it slow?", "Kiln"]]) expect([s, of(s!)?.project]).toEqual([s, p]);
});
