// Azure stands in only while ChatGPT's limit has run out, only for something he asked for, and never past its cap.
import { expect, mock, spyOn, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
class LimitError extends Error { constructor(readonly until: number) { super("ChatGPT’s usage limit has run out."); } }
let account = "a", asked = 0; const spent = new Set(["a"]);
mock.module("../server/astra.ts", () => ({ MODEL: "m", LimitError, text: (text: string) => ({ type: "input_text", text }), full: async () => spent.has(account) ? new LimitError(Date.now() + 3_600_000) : undefined,
	ask: async () => { asked++; if (spent.has(account)) throw new LimitError(Date.now() + 3_600_000); return { text: "chatgpt" }; } }));
const { askText, credential, CAP } = await import("../server/azure.ts");
process.env.RIFF_AZURE = "my-azure"; const home = process.env.HOME; process.env.HOME = await mkdtemp("/tmp/riff-azure-");
await Bun.write(process.env.HOME + "/.pi/agent/models.json", JSON.stringify({ providers: { "my-azure": { baseUrl: "https://test.cognitiveservices.azure.com/openai/v1", apiKey: "!echo key" } } }));
const go = () => ({ system: "", parts: [], signal: new AbortController().signal });

test("Azure ends the moment a login has room, stops at its cap, and needs someone who can stop it", async () => {
	const sent: any[] = [], web = spyOn(globalThis, "fetch").mockImplementation((async (_: string, r: any) => { sent.push(JSON.parse(r.body)); return new Response('data: {"type":"response.output_text.delta","delta":"azure"}\n\ndata: {"type":"response.completed","response":{}}\n\n'); }) as any);
	try {
		expect((await askText(go())).text).toBe("azure"); expect(sent[0].max_output_tokens).toBe(CAP.output);
		expect((await askText(go())).text).toBe("azure"); expect(asked).toBe(1); // not tried again each time
		account = "b"; expect((await askText({ ...go(), model: "azure" })).text).toBe("chatgpt"); account = "a"; // nothing can ask for Azure by name
		await expect(askText({ system: "", parts: [] })).rejects.toThrow("he asked for");
		await expect(askText({ ...go(), signal: AbortSignal.abort() })).rejects.toThrow(/abort/i);
		expect(sent).toHaveLength(2);
		for (let i = 2; i < CAP.hourly; i++) await askText(go());
		await expect(askText(go())).rejects.toThrow("hourly limit"); expect(sent).toHaveLength(CAP.hourly);
	} finally { web.mockRestore(); process.env.HOME = home; delete process.env.RIFF_AZURE; }
});
test("a key command that hangs is killed with everything it started", async () => {
	const stop = new AbortController(), t0 = performance.now(), mark = `99${process.pid}`, hung = credential(`sleep ${mark}; echo x`, stop.signal);
	setTimeout(() => stop.abort(), 50); await expect(hung).rejects.toThrow(/abort/i);
	await expect(credential(`sleep ${mark}`, new AbortController().signal, 50)).rejects.toThrow("no key"); expect(performance.now() - t0).toBeLessThan(1500);
	await Bun.sleep(50); expect(Bun.spawnSync(["pgrep", "-fx", `sleep ${mark}`]).stdout.toString()).toBe("");
});
