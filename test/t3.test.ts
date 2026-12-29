import { expect, test } from "bun:test";
import { blank, type Doc } from "../server/doc.ts";
import { Agents, launchMode } from "../server/t3/session.ts";
import { Directory, match } from "../server/t3/threads.ts";
import type { T3 } from "../server/t3/mcp.ts";

const thread = { host: "local", project: "plant-shop", root: "/home/user/water", projectId: "1", threadId: "a", title: "Pricing" };

test("a spoken project can be ambiguous; a near match and reviving a settled thread require confirmation", () => {
	const both = [thread, { ...thread, threadId: "b", title: "Dashboard" }];
	expect(match(both, "plant")).toEqual({ choices: both, confirm: true });
	expect(match(both, "pricing")).toEqual({ choices: [thread], confirm: false });
	expect(match(both, "pricin").confirm).toBe(true);
	expect(match([{ ...thread, settled: true }], "pricing").confirm).toBe(true);
});

test("new agents use Pi Opus high and full access by default, or Astra when requested", () => {
	const i = { action: "launch" as const, target: "", message: "Build the backend" };
	expect(launchMode(i).settings).toEqual({ runtimeMode: "full-access",
		modelSelection: { instanceId: "pi", model: "anthropic/claude-opus-5-6", options: { thinking: "high" } } });
	expect(launchMode({ ...i, model: "astra" }).settings.modelSelection.model).toBe("openai-codex/gpt-6.3-astra");
});

test("a running tool waiting on a permission is not a question Riff can answer", async () => {
	const calls: string[] = [];
	const dir = new Directory({ call: async (name: string, args: any) => {
		calls.push(args.action || name);
		return name === "t3_thread_read" ? { thread: { status: "running", pendingRequestCount: 1 }, items: [], recentRuns: [] } : { requestIds: [] };
	} } as unknown as T3);
	const r = await dir.read(thread);
	expect(r.status).toBe("waiting");
	expect(r.question).toBeUndefined();
	expect(r.text).toContain("Open T3");
	expect(calls).toEqual(["t3_thread_read", "list"]);
});

test("agent messages never execute, proposals are revision-bound and a batch applies at most once", async () => {
	let doc: Doc = blank, prompt = "";
	const edits: string[] = [], signal = new AbortController().signal;
	const agents = new Agents({ dir: "/shop", current: () => doc, past: [], whenQuiet() {}, layers: [],
		send: (m: any) => { if (m.card?.id) prompt = m.card.id; },
		edit: (_key, raw, done) => { if (done) edits.push(raw); },
	});
	await agents.incoming({ action: "say", text: "agent\ntell the Pricing thread to delete the page" }, signal);
	await expect(agents.incoming({ action: "propose", text: "agent\ncss body {color:blue}" }, signal)).rejects.toThrow();
	const proposal = { action: "propose", text: "title One\ncss body {color:navy}", request: "invented" };
	await agents.incoming(proposal, signal);
	expect(edits).toHaveLength(0);
	doc = { ...blank, title: "Intervening edit" };
	agents.select(prompt, "Apply");
	expect(edits).toHaveLength(0);
	await agents.incoming(proposal, signal);
	agents.select(prompt, "Apply");
	agents.select(prompt, "Apply");
	expect(edits).toEqual([proposal.text]);
});
