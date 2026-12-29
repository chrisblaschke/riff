// Synthetic planner checks, no app launches. bun test/mac-names.ts [--voice]
import { plan } from "../server/mac/plan.ts";
import { warm } from "../server/astra.ts";
import { speak } from "../server/pocket.ts";
const voice = process.argv.includes("--voice");
async function input(words: string) {
	if (!voice) return { typed: words };
	const chunks: Uint8Array[] = [];
	for await (const p of speak(words, new AbortController().signal)) chunks.push(new Uint8Array(p.buffer, p.byteOffset, p.byteLength));
	const data = Buffer.concat(chunks), samples = new Int16Array(data.buffer, data.byteOffset, data.length / 2);
	return { audio: Int16Array.from({ length: Math.floor(samples.length/1.5) }, (_, i) => samples[Math.floor(i*1.5)]) };
}
warm();
let bad = 0;
for (const words of ["Open Draw Studio", "Open Studio", "Open drawstudio"]) {
	const apps = ["Draw Studio", "LM Studio", "Calendar"].map(name => ({ name, running: name === "Calendar" }));
	const p = await plan({ ...await input(words), apps, recent: [], points: [] }, () => {}, AbortSignal.timeout(18000));
	const ok = words === "Open Studio" ? !!p.ask && !p.steps.length && apps.slice(0, 2).every(a => p.options?.includes(a.name)) :
		p.steps.length === 1 && p.steps[0].act === "open" && p.steps[0].app === "Draw Studio";
	if (!ok) bad++;
	console.log({ words, voice, ok, steps: p.steps, ask: p.ask, options: p.options });
}
process.exit(bad ? 1 : 0);
