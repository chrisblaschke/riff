// A slow turn and a slow send are different: neither should hold up work for another thread.
import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { load } from "../server/mac/places.ts";
import { directJob, jobPicture, Worker, type News } from "../server/mac/worker.ts";
import { Directory } from "../server/t3/threads.ts";

const signal = new AbortController().signal, page = "https://orchard.test/menu", project = "site orchard-a1b2c3";
const rows = ["Orchard menu", "Orchard delivery", "Sundial", "Fruit"].map((title, n) => ({ title, project: n >= 2 ? "Clock" : "Fruit", id: String(n), env: "local", host: "", at: Date.now() }));
async function setup(path: string | null = null) {
	await load({ rows, pages: [], apps: [], now: Date.now() });
	const calls: any[] = [], running = new Map<string, string>(), said = new Map<string, string>(), waiting = new Map<string, () => void>(), question = new Set<string>();
	let id = 0;
	const t3 = { async screenshot(jpeg: string) { return { id: jpeg }; }, async call(name: string, args: any) {
		calls.push({ name, ...args }); const t = args.threadId, runId = running.get(t), status = waiting.has(t) ? "running" : "completed";
		if (name === "t3_thread_read") return { thread: { title: rows[+t]?.title, latestRunId: runId, activeRunId: waiting.has(t) ? runId : null, pendingRequestCount: +question.has(t), status }, items: [{ type: "assistant_message", text: said.get(t), runId }] };
		if (name === "t3_thread_list") return { threads: [...waiting.keys()].map(t => ({ threadId: t, status: "running", title: rows[+t]?.title })) };
		if (name === "t3_thread_wait") { await new Promise<void>(resolve => waiting.set(t, resolve)); return { status: question.has(t) ? "waiting" : "completed", timedOut: false }; }
		if (name === "t3_project_list") return { projects: [{ workspaceRoot: process.env.RIFF_WORKER_ROOT ?? process.env.HOME, id: "p" }] };
		if (name === "t3_pending_request") {
			if (args.action === "list") return { requestIds: ["q" + t] };
			if (args.action === "read") return { questions: [{ id: "style", question: "Which style?", options: [{ label: "Dark", value: "d" }, { label: "Light", value: "l" }] }] };
			question.delete(t); return {};
		}
		if (name === "t3_thread_interrupt") return {};
		if (!/send|launch/.test(name)) throw Error(name);
		const threadId = t ?? "work" + ++id, steer = waiting.has(threadId), run = steer ? runId! : "run" + ++id;
		running.set(threadId, run);
		return { threadId, runId: run, delivery: steer ? "steered" : "started" };
	} };
	const dir = new Directory(t3 as any), worker = new Worker(dir, path, 5, [1]), news: News[] = [];
	worker.onNews = n => { news.push(n); worker.told(); };
	return { worker, calls, news, dir, said, t3, wake: async (t: string, line?: string) => {
		if (!line) question.add(t); else { question.delete(t); said.set(t, line); }
		waiting.get(t)!(); waiting.delete(t); await Bun.sleep(1);
	} };
}

test("a named handoff and later site edits steer the actual thread, with the pointer display; only its result comes back", async () => {
	const path = `/tmp/riff-jobs-${process.pid}.json`;
	try {
		const { worker, calls, news, dir, wake } = await setup(path);
		const words = "Tell the menu thread to move this below the map.", picture = jobPicture(words, false, [
			{ picture: "p1", jpeg: "private" }, { picture: "p2", jpeg: "pointed", width: 400, height: 200 }], { picture: "p2", x: 30, y: 70 });
		await worker.start(words, { page, pointer: picture?.pointer }, signal, "The lunch hours", { page, project, thread: directJob(words), jpeg: picture?.jpeg });
		await worker.start("Slower, please.", {}, signal, undefined, { page: "https://orchard.test/" });
		const sends = calls.filter(c => c.name.includes("send"));
		expect(sends.map(c => c.threadId)).toEqual(["0", "0"]); expect(sends[1].mode).toBe("auto");
		expect(sends[0].attachments).toEqual([{ id: "pointed" }]);
		for (const data of [words, "The lunch hours", page, "30,70"]) expect(sends[0].message).toContain(data);
		expect(calls.some(c => c.name.includes("launch"))).toBe(false);
		await wake("0", "The hours are under the map. It’s live.\n\nDetails.");
		expect(news.map(n => n.text)).toEqual(["The hours are under the map. It’s live."]);
		const resumed = new Worker(dir, path); await resumed.start("And on mobile.", {}, signal, undefined, { project, thread: directJob("Pass it to that thread.") });
		expect(calls.findLast(c => c.name.includes("send")).threadId).toBe("0");
	} finally { rmSync(path, { force: true }); }
});

test("live status and questions stay with their own thread while other sends and personal work are in flight", async () => {
	const { worker, calls, news, said, wake, t3 } = await setup(), blocked = Promise.withResolvers<void>(), call = t3.call;
	t3.call = async (name, args) => { if (name === "t3_thread_send" && args.threadId === "2") await blocked.promise; return call(name, args); };
	const first = worker.start("Check the clock.", {}, signal, undefined, { thread: "Sundial" });
	await worker.start("Find today's menu.", {}, signal, undefined, { thread: "menu", page });
	said.set("0", "Checking lunch prices."); expect((await worker.status())?.said).toBe("Checking lunch prices.");
	blocked.resolve(); await first;
	expect((await worker.status())?.said).toBe("Checking lunch prices.");
	expect(worker.runFor("0")).toBeDefined(); expect(worker.runFor("2")).toBeDefined(); expect(worker.runFor("3")).toBeUndefined();
	expect(await worker.report("all")).toHaveLength(2);
	await wake("0"); await wake("2", "The clock works.");
	expect(news.map(n => n.kind)).toEqual(["question", "result"]);
	await worker.answer(worker.asked!, { words: "the second one" }, signal);
	expect(calls.find(c => c.action === "respond")).toMatchObject({ threadId: "0", requestId: "q0", answers: { style: "l" } });
	for (const words of ["Search my messages for a receipt.", "Find my photos of the garden."]) await worker.start(words, {}, signal, undefined, { page });
	expect(calls.filter(c => c.name === "t3_thread_launch")).toHaveLength(2);
});

test("an answer in T3 releases the next question and it goes back to its own agent", async () => {
	const { worker, calls, news, wake } = await setup();
	await worker.start("Update prices.", {}, signal, undefined, { thread: "menu" });
	await worker.start("Set the time.", {}, signal, undefined, { thread: "sundial" });
	await wake("0"); await wake("2");
	expect(news.map(n => n.asked?.requestId)).toEqual(["q0"]);
	await wake("0", "Prices updated.");
	expect(news.at(-1)?.asked?.requestId).toBe("q2");
	await worker.answer(worker.asked!, { option: 0 }, signal);
	expect(calls.find(c => c.action === "respond").threadId).toBe("2");
});

test("correcting a destination cancels just that run, carries the original words and changes the site's default", async () => {
	const { worker, calls } = await setup();
	await expect(worker.start("Fix this.", {}, signal, undefined, { thread: "Orchard", page })).rejects.toThrow(/which/i);
	expect(calls).toEqual([]);
	await worker.start("Change the heading.", {}, signal, undefined, { thread: "menu", page });
	await worker.start("No, the other thread.", {}, signal, undefined, { thread: directJob("No, the other thread.") });
	await worker.start("Use blue.", {}, signal, undefined, { page });
	const sends = calls.filter(c => c.name.includes("send"));
	expect(sends.map(c => c.threadId)).toEqual(["0", "1", "1"]); expect(sends[1].message).toContain("Change the heading.");
	expect(calls.filter(c => c.name === "t3_thread_interrupt").map(c => [c.threadId, c.runId, c.stop])).toEqual([["0", "run1", undefined]]);
	await worker.start("Give that to the worker instead.", {}, signal, undefined, { thread: "worker", redirect: true });
	expect(calls.findLast(c => c.name.includes("launch")).message).toContain("Use blue.");
});
