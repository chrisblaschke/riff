// Speaks to a running Riff in real time and prints what changed and when. Usage: bun test/live.ts <port> <project> <"say:words"|"typed words"|wait:ms>...
import { quiet as hush, speak } from "./mac/speak.ts";
const [port, project, ...steps] = process.argv.slice(2);
const clips = new Map<string, Int16Array>(); for (const s of steps) if (s.startsWith("say:")) clips.set(s, (await speak(s.slice(4), "eve", 1, false)).pcm);
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?p=${project}`, { headers: { origin: `http://127.0.0.1:${port}` } } as any);
let t0 = 0, doc: any, idle = true;
const at = () => ((performance.now() - t0) / 1000).toFixed(2).padStart(6) + "s";
ws.onmessage = ({ data }) => {
	if (typeof data !== "string") return; // Riff's voice
	const m = JSON.parse(data);
	if (m.type === "doc") doc = m;
	else if (m.type === "state") { if (idle !== (m.state === "idle")) console.log(at(), m.state, m.deep ? "(deep)" : ""); idle = m.state === "idle"; }
	else if (m.type === "changes") console.log(at(), "CHANGE", m.changes.slice(-2).map((c: any) => `${c.target} ${c.prop} ${c.from ?? ""}→${c.to ?? ""}`).join(" | ").slice(0, 200));
	else if (m.type !== "history" && m.type !== "saved") console.log(at(), JSON.stringify(m).slice(0, 300));
};
await new Promise(r => ws.onopen = r);
t0 = performance.now();
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms)), quiet = new Int16Array(320);
let talking: Int16Array<ArrayBuffer>[] = [], live = steps.some(s => s.startsWith("say:"));
hush();
if (live) (async () => { let next = performance.now(); while (true) { ws.send(talking.shift() ?? quiet); next += 20; await sleep(Math.max(0, next - performance.now())); } })();
await sleep(2500);
for (const step of steps) {
	if (step.startsWith("wait:")) { await sleep(+step.slice(5)); continue; }
	if (step.startsWith("pin:")) { // pin the first element with this tag or class
		const id = new RegExp(`<${step.slice(4)}[^>]* data-r="([^"]+)"|<\\w+ data-r="([^"]+)" class="${step.slice(4)}`).exec(doc.body)?.slice(1).find(Boolean);
		console.log(at(), "--- pins", id); ws.send(JSON.stringify({ type: "pointer", id, what: step.slice(4), pinned: true })); continue;
	}
	if (step.startsWith("!")) { console.log(at(), "--- types without waiting"); ws.send(JSON.stringify({ type: "typed", text: step.slice(1) })); continue; }
	if (clips.has(step)) {
		const pcm = clips.get(step)!;
		console.log(at(), `--- ${step} (${(pcm.length / 16000).toFixed(1)}s)`);
		for (let i = 0; i + 320 <= pcm.length; i += 320) talking.push(pcm.slice(i, i + 320));
		while (talking.length) await sleep(20);
		console.log(at(), "--- clip ends");
	} else { console.log(at(), `--- types "${step}"`); ws.send(JSON.stringify({ type: "typed", text: step })); }
	idle = false; await sleep(400);
	while (!idle) await sleep(50);
}
await sleep(800);
console.log(doc.css.slice(0, 600)); console.log(doc.body.slice(0, 400));
process.exit();
