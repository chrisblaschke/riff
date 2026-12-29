// "What is it doing?" while a thread only waits: the answer is what its helper is doing, as T3 has it.
import { expect, test } from "bun:test";
import { load } from "../server/mac/places.ts";
import { Worker } from "../server/mac/worker.ts";
import { readStatus } from "../server/t3/status.ts";

const TASK = "Act as the review sub-agent for this task.\n\nReview the latest garden and planting-time changes for launch blockers.";
const SAID = "I'm checking the planting-time totals against the garden plan.";
const message = (type: string, text: string, runId = "c1") => ({ type, text, runId, status: "completed" });
const spawned = (more = {}) => ({ type: "subagent", subagentId: "task1", title: "Final launch review", text: TASK, status: "running", runId: "p1", ...more });
const child = (more = {}) => ({ thread: { threadId: "child", title: "Final launch review", status: "running", activeRunId: "c1", latestRunId: "c1", providerInstanceId: "gemini", model: "gemini-test", ...more },
	recentRuns: [{ runId: "c1", status: "running" }], items: [message("user_message", TASK), message("assistant_message", SAID)] });
const parent = (more = {}, items: any[] = [spawned(), message("assistant_message", "Waiting on Final launch review.", "p1")]) =>
	({ thread: { threadId: "0", title: "Garden app", status: "waiting", activeRunId: null, latestRunId: "p1", pendingRequestCount: 0, ...more }, recentRuns: [], items });
const pending = (more = {}) => ({ pendingBackgroundTasks: [{ taskId: "task1", kind: "subagent", description: "Final launch review", childThreadId: "child", ...more }] });

function fake(threads: Record<string, any>, active: any[] = []) {
	const calls: any[] = [];
	return { calls, t3: { async call(name: string, args: any = {}) {
		calls.push({ name, ...args });
		if (name === "t3_thread_list") return { threads: args.includeSubagents ? active : active.filter(t => !t.parentThreadId) };
		if (name !== "t3_thread_read") throw Error(name);
		const t = await threads[args.threadId]; if (!t) throw Error("thread_not_found"); return t;
	} } };
}

test("a thread waiting on Final launch review answers with Gemini and what it's reviewing, in one more read", async () => {
	const { t3, calls } = fake({ 0: parent(pending()), child: child() });
	await load({ rows: [{ title: "Garden app", project: "Garden", id: "0", env: "local", host: "", at: Date.now() }], pages: [], apps: [], now: Date.now() });
	const s: any = await new Worker({ t3, pending: async () => undefined } as any, null).report("Garden app");
	expect(s.status).toBe("waiting");
	expect(s.helpers).toEqual([{ title: "Final launch review", agent: "gemini", model: "gemini-test", status: "running", task: "Review the latest garden and planting-time changes for launch blockers.", said: SAID }]);
	expect(calls.map(c => c.threadId)).toEqual(["0", "child"]);
});

test("during the parent's own turn T3 doesn't name the helper, so it's found among the active threads", async () => {
	const rows = [{ threadId: "0", title: "Garden app", status: "running" }, { threadId: "child", title: "Final launch review", parentThreadId: "0", relationshipToParent: "subagent", status: "running" },
		{ threadId: "fork", title: "Another try", parentThreadId: "0", relationshipToParent: "fork", status: "running" }, { threadId: "other", title: "Final launch review", parentThreadId: "9", relationshipToParent: "subagent", status: "running" }];
	const { t3, calls } = fake({ 0: parent({ status: "running", activeRunId: "p1" }), child: child() }, rows);
	expect((await readStatus(t3, { threadId: "0" })).helpers).toMatchObject([{ agent: "gemini", said: SAID }]);
	expect(calls).toHaveLength(3);
	const all: any = await new Worker({ t3, pending: async () => undefined } as any, null).report("all");
	expect(all).toHaveLength(1); expect(all[0].helpers).toMatchObject([{ agent: "gemini", said: SAID }]);
});

test("nothing is made up: a helper that can't be read is only what its parent knows, and one that needs him says so", async () => {
	const task = "Review the latest garden and planting-time changes for launch blockers.";
	for (const lost of [undefined, new Promise(() => {})]) // gone, or too slow
		expect((await readStatus(fake({ 0: parent(pending()), child: lost }).t3, { threadId: "0" }, { patience: 20 })).helpers).toEqual([{ title: "Final launch review", status: "running", task }]);
	expect((await readStatus(fake({ 0: parent(pending({ childThreadId: undefined }), []) }).t3, { threadId: "0" })).helpers).toEqual([{ title: "Final launch review", status: "unknown" }]);
	expect((await readStatus(fake({ 0: parent(pending()), child: child({ pendingRequestCount: 1 }) }).t3, { threadId: "0" })).helpers?.[0].status).toBe("waiting for input");
	const old = child(); old.items = [message("assistant_message", "Yesterday's review is done.", "c0"), message("user_message", TASK)];
	expect((await readStatus(fake({ 0: parent(pending()), child: old }).t3, { threadId: "0" })).helpers?.[0].said).toBeUndefined();
});

test("no extra reads without a live helper, for a command, or when only the last words are wanted; at most three otherwise", async () => {
	const reads = async (p: any, o = {}) => { const { t3, calls } = fake({ 0: p, child: child() }); const s = await readStatus(t3, { threadId: "0", environmentId: "mac" }, o); expect(calls.every(c => c.environmentId === "mac")).toBe(true); return [calls.length, s.helpers?.length ?? 0]; };
	expect(await reads(parent({ status: "completed" }, [spawned({ status: "completed" })]))).toEqual([1, 0]);
	expect(await reads(parent({ pendingBackgroundTasks: [{ taskId: "x", kind: "command", description: "curl -H SECRET" }] }))).toEqual([1, 0]);
	expect(await reads(parent(pending()), { helpers: 0 })).toEqual([1, 0]);
	expect(await reads(parent({ pendingBackgroundTasks: [1, 2, 3, 4, 5].map(n => ({ taskId: "t" + n, kind: "subagent", childThreadId: "child" })) }))).toEqual([4, 3]);
});
