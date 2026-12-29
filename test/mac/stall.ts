// bun test/mac/stall.ts — real WebSockets, fake model and Mac. Takes ~13 s so it's not in the unit suite.
import assert from "node:assert/strict";

let loaded = 0;
const server = Bun.serve({
	hostname: "127.0.0.1", port: 0,
	fetch(req, s) { if (!s.upgrade(req)) return new Response(null, { status: 404 }); },
	websocket: { idleTimeout: 0, async message(ws, data) {
		const { input, generate, previous_response_id } = JSON.parse(String(data)), send = (type: string, fields = {}) => ws.send(JSON.stringify({ type: `response.${type}`, ...fields }));
		send("created");
		if (generate === false) return void send("completed", { response: { id: "view" + ++loaded } });
		if (previous_response_id) {
			send("output_text.delta", { delta: previous_response_id + ":" + input.length });
			return void send("completed", { response: { id: "answer" } });
		}
		if (!input.length) {
			send("output_item.added", { output_index: 0, item: { type: "reasoning" } });
			await Bun.sleep(13_000); // no visible progress while thinking
			send("output_text.delta", { delta: "Ready." });
			send("completed", { response: { id: "slow" } });
		} else if (input.at(-1).type === "function_call_output") {
			assert.equal(input.at(-2).call_id, "step");
			assert.equal(input.at(-1).output, "Scrolled.");
			send("output_text.delta", { delta: "Done." });
			send("completed", { response: { id: "next" } });
		} else {
			send("output_item.added", { output_index: 0, item: { type: "function_call", name: "mac", call_id: "step" } });
			send("function_call_arguments.delta", { output_index: 0, delta: '{"steps":[{"act":"scroll","by":[0,100]},' });
			// No more packets, not even a close. The first step can already run.
		}
	} },
});
process.env.RIFF_ASTRA_URL = `ws://127.0.0.1:${server.port}`;
try {
	const { Brain } = await import("../../server/mac/brain.ts");
	const brain = new Brain(undefined, null), done: unknown[] = [];
	const { respond, text } = await import("../../server/astra.ts"), signal = AbortSignal.timeout(20_000);
	// If he resumes after a pause, both guesses should send just his words, each on its own preload.
	const scene = brain.scene([text("FRONT")], false, true);
	for (const [i, words] of ["Move", "Move it down"].entries()) {
		await scene.prepare();
		const answer = scene.ask([text("HE SAYS: " + words)], signal);
		while (!answer.result && !answer.error) await answer.more(signal);
		assert.equal(answer.result?.text, "view" + (i + 1) + ":1");
	}
	scene.close();
	const [slow, r] = await Promise.all([
		respond({ items: [], effort: "high", onCall() {}, signal }),
		brain.run({ typed: "Scroll down", at: 0, items: [] }, [], {
			mac: async ({ steps }) => { done.push(...steps); return { out: "Scrolled." }; },
		}, Promise.resolve(), signal),
	]);
	assert.equal(slow.text, "Ready.");
	assert.deepEqual(done, [{ act: "scroll", by: [0, 100] }]);
	assert.equal(r.say, "Done.");
} finally { await server.stop(true); }
