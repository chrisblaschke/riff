import { expect, test } from "bun:test";
import { History } from "../server/t3/history.ts";
import { discussion, threadPlace } from "../server/mac/places.ts";

const signal = new AbortController().signal;
test("a discussion is found by what he asked and the answer, even with a misleading title hit here and a better conversation on another machine", async () => {
	const ask = "Open the thread where we discussed pears, plums and apples for pies.", calls: string[] = [];
	const history = new History(async (name, args) => {
		if (name === "t3_environment_links") return { links: ["laptop", "another owner"].map(label => ({ label, environmentId: label, status: "reachable" })) };
		calls.push(name + ":" + (args.environmentId ?? "local"));
		if (name === "t3_thread_search") {
			expect(args.query).toBe("pears plums apples pies"); expect(args.allProjects).toBe(true);
			return { matches: args.environmentId ? [{ title: "Weekend", threadId: "one", source: "user", messageCreatedAt: "2026-03-02" }] : [
				{ title: "Pears, plums and apples for pies", threadId: "two", source: "title" }, { title: "Find my thread", threadId: "three", source: "user" }] };
		}
		const thread = { title: "Weekend", createdAt: "2026-03-01", link: "[Weekend](t3-thread://v2/laptop/one)" };
		if (args.threadId === "one" && args.afterPosition === undefined) return { thread, earlierPosition: 200, items: [{ updatedAt: "2026-03-09" }] };
		const lines = args.threadId === "one" ? ["Which pears, plums and apples work in pies?", "Plums and apples make the best pies."] : args.threadId === "two" ? ["Our fruit logo needs work."] : [ask];
		return { thread, items: lines.map((text, n) => ({ type: n ? "assistant_message" : "user_message", text, updatedAt: "2026-03-02", position: n + 102, runId: "one" })) };
	}, ["laptop"]);
	expect(discussion("Open the Weekend thread")).toBeUndefined();
	const { target } = await history.lookup(discussion(ask)!, true, signal);
	expect(threadPlace(target!).id).toBe("t3-thread://v2/laptop/one");
	expect(calls.filter(c => c.endsWith("another owner"))).toHaveLength(0);
	expect(calls.filter(c => c === "t3_thread_read:laptop")).toHaveLength(2);
});

test("close discussions supply short evidence and stable choices rather than guessing", async () => {
	const history = new History(async (name, args) => {
		if (name === "t3_environment_links") return { links: [] };
		if (name === "t3_thread_search") return { matches: ["one", "two", "three"].map(threadId => ({ threadId, source: "assistant", title: "Ideas" })) };
		return { thread: { title: "Ideas", startedBy: { personId: args.threadId === "three" ? "other" : "me" } }, items: [{ type: "assistant_message", text: "Notes. ".repeat(100) + "Lunch menu: " + args.threadId, updatedAt: "2026-03-09" }] };
	}, []);
	const { target, options } = await history.lookup("lunch menu", true, signal);
	expect(target).toBeUndefined(); expect(options).toHaveLength(2);
	expect(options![1].excerpts[0]).toContain("Lunch menu: two"); expect(options![1].excerpts[0].length).toBeLessThan(500);
	expect((await history.lookup(options![1].id, true, signal)).target?.threadId).toBe("two");
});
