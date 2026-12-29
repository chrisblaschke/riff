// bun test/cua/provider.ts <end time with zone> >> ~/.cache/riff/provider.log
import { ask, cool, limits, text, warm } from "../../server/astra.ts";

const until = Date.parse(process.argv[2]), period = 300_000;
if (!Number.isFinite(until)) throw Error("Give an end time with zone.");
const room = () => Date.now() < until && (limits.used ?? 0) < 40;

async function probe(model: string) {
	const start = Date.now(), times: Record<string, number> = {};
	const log = (result: object) => console.log(JSON.stringify({ time: new Date(start).toISOString(), model, ...times, done: Date.now() - start, used: limits.used, ...result }));
	try {
		const r = await ask({ model, system: "Repeat the user's word exactly once.", parts: [text("ready")], effort: "low",
			timing: p => { if (p === "created" || p === "token") times[p] ??= Date.now() - start; }, signal: AbortSignal.timeout(30_000) });
		log({ tier: r.tier, ok: r.text.trim() === "ready" });
	} catch (e) { log({ error: (e as Error).name }); }
}

for (let n = 0; room(); n++) {
	const next = Date.now() + period;
	warm(); await Bun.sleep(2000);
	if (room()) await probe("gpt-6.2-sol");
	if (!n && room()) await probe("gpt-6.1-terra");
	cool();
	if (room()) await Bun.sleep(Math.max(0, Math.min(next, until) - Date.now()));
}
process.exit();
