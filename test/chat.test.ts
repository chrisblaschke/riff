// What he reads back in the chat, and what Riff still goes by. All of it invented.
import { afterAll, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
mock.module("../server/vad.ts", () => ({ FRAME: 512, Vad: { create: async () => ({ async score() { return 0; }, reset() {} }) } }));
mock.module("../server/pocket.ts", () => ({ RATE: 24000, async *speak() {} }));
const { MacSession } = await import("../server/mac/session.ts"), { Brain } = await import("../server/mac/brain.ts"), { entry, history, safe } = await import("../server/mac/chat.ts");
test("Open in T3 encodes the worker id once, including old receipts", async () => {
	const { threadLink } = await import("../server/mac/chat.ts");
	const hosted = "https://app.t3.codes/threads/box/mcp%3Alaunch%3Aabc123", wanted = "t3-thread://v2/box/mcp:launch:abc123";
	expect(threadLink("t3-thread://v2/box/mcp%3Alaunch%3Aworker-12.a_b")).toBe("t3-thread://v2/box/mcp:launch:worker-12.a_b");
	expect(threadLink(hosted)).toBe(wanted);
	expect(entry({ id: "1", at: 0, items: [], note: "Sent.", link: "t3-thread://v2/box/mcp%3Alaunch%3Aabc123" }).parts[0]?.link).toBe(wanted);
	expect(threadLink("https://app.t3.codes/threads/box/task%253A1")).toBe("t3-thread://v2/box/task%3A1");
	expect(threadLink("https://app.t3.codes/threads/box/bad%2Fid")).toBeUndefined();
});
const dir = mkdtempSync(tmpdir() + "/riff-chat-"), said = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const until = async (f: () => unknown) => { const end = Date.now() + 3000; while (!f() && Date.now() < end) await Bun.sleep(5); expect(!!f()).toBe(true); };

test("he reads the whole answer as it comes, what was dropped is plain, and starting fresh lasts", async () => {
	const path = dir + "/chat.jsonl", long = "One. " + "It goes on for a while. ".repeat(80) + "The end.", hold = Promise.withResolvers<void>(); let fail = false;
	const brain = new Brain(async ({ onText }: any) => { if (fail) throw new Error("gone"); onText?.("One. It"); await hold.promise; onText?.(long); return { items: [said(long)], text: long } as any; }, path); brain.racing = false;
	const out: any[] = [], mac = new MacSession(d => { if (typeof d === "string") out.push(JSON.parse(d)); }, undefined, async () => undefined, undefined, brain, undefined);
	const send = (m: object) => mac.receive(JSON.stringify({ gen: 1, ...m })), chats = () => out.filter(m => m.type === "chat");
	send({ type: "hello", displays: [], apps: [], can: ["chat"] }); send({ type: "view", n: 1, pictures: [], front: { window: { id: 1, app: "Notes", title: "x" }, controls: [] } });
	send({ type: "chat", open: true }); expect(chats()[0]).toMatchObject({ all: true, turns: [], more: false, remembers: null }); // also outside a session
	send({ type: "listen", on: true }); send({ type: "typed", text: "tell me a story" });
	await until(() => chats().some(m => m.now.you === "tell me a story" && m.now.riff === "One. It")); hold.resolve();
	await until(() => chats().some(m => m.turns[0]?.parts[0]?.text === long.trim()));
	expect(chats().at(-1).turns.length + chats().at(-1).remembers).toBeGreaterThan(0);
	fail = true; send({ type: "typed", text: "and another" }); await until(() => chats().some(m => m.turns.some((t: any) => t.you === "and another" && t.parts[0].failed)));
	expect(brain.turns.length).toBe(1); // the failure is for him to see, not part of what Riff goes by
	expect(new Brain(undefined, path).turns.length).toBe(1);
	send({ type: "chat", fresh: true }); expect(chats().at(-1)).toMatchObject({ turns: [{ fresh: true }], remembers: null });
	expect(new Brain(undefined, path).turns).toEqual([]); expect(history(brain).map(e => e.you)).toEqual(["tell me a story", "and another", undefined]);
	mac.close();
}, 15_000);

test("a long history comes in pages, newest first", () => {
	const brain = new Brain(undefined, dir + "/long.jsonl"), out: any[] = []; for (let i = 0; i < 100; i++) brain.note({ typed: `ask ${i}` }, `answer ${i}`);
	const mac = new MacSession(d => { if (typeof d === "string") out.push(JSON.parse(d)); }, undefined, async () => undefined, undefined, brain, undefined);
	const chat = (m: object) => { mac.receive(JSON.stringify({ gen: 1, type: "chat", ...m })); return out.findLast(m => m.type === "chat"); };
	mac.receive(JSON.stringify({ gen: 1, type: "hello" }));
	const a = chat({ open: true }), b = chat({ before: a.turns[0].id }), c = chat({ before: b.turns[0].id });
	expect([a, b, c].map(m => [m.turns.length, m.turns[0].you, m.more])).toEqual([[40, "ask 60", true], [40, "ask 20", true], [20, "ask 0", false]]);
	expect(a.remembers).toBe(brain.turns[0].at); mac.close();
});

test("what it did is one plain line that opens to the rest, and keys stay hidden", () => {
	const call = (name: string, args: object, output?: string) => [{ type: "function_call", call_id: name, name, arguments: JSON.stringify(args) }, ...output ? [{ type: "function_call_output", call_id: name, output }] : []];
	const e = entry({ id: "1", at: 1, heard: "save it", about: "Notes", items: [...call("mac", { steps: [{ act: "open", app: "Notes" }, { act: "click", on: "k7" }] }, `Done. ${JSON.stringify([{ step: { act: "open", app: "Notes" }, status: "done" }, { step: { act: "click", on: "k7", expect: 'button "Save"' }, status: "done" }])}`),
		...call("bash", { command: "cat .env", doing: "Checking the server" }, "API_KEY=abcd1234efgh"), ...call("page", { ops: "text @1 Hi" }, "Not changed"), said("(From his T3 job, result: Built it.)")] });
	expect(e.saw).toBe("Notes"); expect(e.parts.map(p => [p.kind, p.text, !!p.failed])).toEqual([["did", "Opened Notes, clicked Save", false], ["did", "Ran a command: checking the server", false], ["did", "Changing the page didn’t work", true], ["news", "Built it.", false]]);
	expect(e.parts[1].detail).not.toContain("abcd1234"); expect(safe("Authorization: Bearer abcdefghijklmnop.qrs")).not.toContain("abcdefgh"); expect(safe("the secret: be kind")).toContain("be kind");
	expect(entry({ id: "2", at: 1, items: [said("(From his T3 job, result: Built it.)")], news: { kind: "result", text: "Built it.", full: "Built it.\n\n- all of it", link: "t3-thread://v2/a/b" } }).parts).toEqual([{ kind: "news", text: "Built it.\n\n- all of it", link: "t3-thread://v2/a/b" }]);
});
