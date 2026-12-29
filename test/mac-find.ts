// "Go to the website with ..." said aloud to real Astra. The browser is a stand-in and nothing is opened: what counts is that it
// looks there, not in code, and that something happens within seconds. bun test/mac-find.ts [times]
import { speak, quiet } from "./mac/speak.ts";
import { MacSession } from "../server/mac/session.ts";
import { Brain } from "../server/mac/brain.ts";
import { warm } from "../server/astra.ts";
import { warmShortcuts } from "../server/mac/shortcuts.ts";

const TABS = "Who needs water | Garden Plots — wplots1 plots.test/work\nModel price comparison — wprice1 models.test/prices\nNew Tab — wnewtb1 newtab";
const RECENT = `OTHER PAGES FROM THE LAST FEW DAYS (data)
Weekly report | Bees are busy — wbees01 reports.test/bees.html (3 h ago) [Bees are busy. Here is why. / How it works]
Fern guide — wferns1 reports.test/fern-guide.html (4 days ago)
Inbox (4) — wmail01 mail.test/ (1 h ago)
Following up on the contract - Mail — wmail02 mail.test/m/2 (4 h ago)
Careers – Linear — wjobs01 linear.test/careers (2 h ago)`;
const found = (best: string) => `BEST MATCHES (data)\n${best}\n\n${RECENT}`;
const CASES: { say: string; best: string; opens?: string; asks?: boolean; does?: string; /** An app from before the bar could move. */ old?: boolean }[] = [
	{ say: "Uh, go to the, uh, website with the six rules.", best: "Research | Our method — wresch1 research.test/method (2 days ago) “…Our work rests on six rules. 01 Evidence 02…”\nLight ruled paper — wlight1 react.test/light-ruled (15 days ago)", opens: "wresch1" },
	{ say: "Go to the website with the six rules.", best: "Light ruled paper — wlight1 react.test/light-ruled (15 days ago)\nResearch heroes — whero01 reports.test/heroes.html (9 days ago) “…Explore all four rules…”", asks: true },
	{ say: "Open the tab with the model prices.", best: "Model price comparison — wprice1 models.test/prices (open now)", opens: "wprice1" },
	{ say: "Pull up that page about ferns I had the other day.", best: "Fern guide — wferns1 reports.test/fern-guide.html (4 days ago)", opens: "wferns1" },
	{ say: "Find the doc where we compared the two vendors.", best: "Vendor comparison, March — wvend01 docs.test/a (6 days ago)\nVendor comparison, June — wvend02 docs.test/b (6 days ago)", asks: true },
	{ say: "Bring up the chat box that you have, like your chat, uh, in my left monitor. I can't see it anymore.", best: "none", does: "bar 2" },
	{ say: "Bring up the chat box that you have, like your chat, uh, in my left monitor. I can't see it anymore.", best: "none", opens: "chat left", old: true },
	{ say: "Where did you go? Come over here.", best: "none", does: "bar pointer" },
	{ say: "Open the page with everything we've said, on my right screen.", best: "none", opens: "chat right" },
	{ say: "Go to Hacker News.", best: "none", opens: "news.ycombinator.com" },
];
const clips = await Promise.all(CASES.map(async c => (await speak(c.say, "michael", 1, false)).pcm)), ago = (await speak("How much space is left on the server?", "michael", 1, false)).pcm;
quiet(); await warmShortcuts(); warm(); await Bun.sleep(1500);
async function run(i: number) {
	const c = CASES[i], did: string[] = []; let ended = Infinity, first = 0, heardFrom = 0; const at = () => (performance.now() - ended) / 1000;
	const brain = new Brain(undefined, null, undefined, async (name, a) => {
		did.push(`${at().toFixed(1)} ${name} ${a.query ?? (a.page && [a.page, a.screen].filter(Boolean).join(" ")) ?? a.command ?? a.path}`.slice(0, 150)); if (name === "open_page") first ||= at();
		await Bun.sleep(name === "find_page" ? 200 : 2500); return { out: name === "find_page" ? found(c.best) : name === "open_page" ? "Opened in a new tab." : "No matches." };
	});
	brain.tabs = () => TABS; brain.turns = [{ id: "0", at: Date.now() - 60_000, heard: "How much space is left on the server?", audio: ago, his: true, items: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "300 gigabytes." }] }] }];
	const front = { window: { id: 4, app: "Google Chrome", url: "https://plots.test/work" }, complete: true, controls: ['k1 link "Plots" [1,1 90x9]'] };
	const mac: MacSession = new MacSession(d => { if (typeof d !== "string") return; const m = JSON.parse(d);
		if (m.type === "caption" && m.from === "riff") { did.push(`${at().toFixed(1)} says ${m.text}`); heardFrom ||= at(); }
		if (m.type === "question" && m.question) { did.push(`${at().toFixed(1)} asks ${m.question} ${JSON.stringify(m.options)}`); first ||= at(); }
		if (m.type === "call") { if (m.call.message === "bar") { did.push(`${at().toFixed(1)} bar ${m.call.display ?? "pointer"}`); first ||= at(); } if (m.call.message === "do") did.push("mac " + JSON.stringify(m.call.steps)); queueMicrotask(() => send({ type: "reply", id: m.id, reply: m.call.message === "see" ? front : m.call.message === "look" ? { pictures: [] } : { status: "done", left: 0, outcomes: [] } })); }
	}, undefined, undefined, undefined, brain);
	const send = (m: object) => mac.receive(JSON.stringify({ gen: 1, ...m }));
	send({ type: "hello", ...!c.old && { can: ["bar"] }, displays: [{ id: 1, frame: [0, 0, 1512, 982] }, { id: 2, frame: [-2560, 0, 2560, 1440] }, { id: 3, frame: [1512, 0, 1920, 1080] }], apps: [{ name: "Notes" }, { name: "Google Chrome" }] }); send({ type: "listen", on: true }); send({ type: "view", n: 1, pictures: [], front });
	const pcm = clips[i], t0 = performance.now();
	for (let k = 0; !first && k < pcm.length / 320 + 1000; k++) { await Bun.sleep(Math.max(0, t0 + k * 20 - performance.now())); if (k * 320 >= pcm.length && ended === Infinity) ended = performance.now(); const f = new Int16Array(320); f.set(pcm.subarray(k * 320, k * 320 + 320)); mac.receive(new Uint8Array(f.buffer)); }
	mac.close();
	const last = did.join("\n"), ok = !/ (bash|read) /.test(last) && (c.does ? last.includes(c.does) : c.opens ? last.includes(c.opens) && / open_page /.test(last) : / asks /.test(last));
	return { ok, first, did };
}
const log = console.log; console.info = () => {}; console.log = (...a: any[]) => { if (!/^mac /.test(String(a[0]))) log(...a); };
let right = 0; const times: number[] = [], jobs = Array.from({ length: +process.argv[2] || 1 }, () => CASES.keys().toArray()).flat(), all = jobs.length;
await Promise.all(Array.from({ length: 4 }, async () => { for (let i; (i = jobs.shift()) !== undefined;) { const r = await run(i); right += +r.ok; if (r.first) times.push(r.first); log(`${r.ok ? "ok   " : "WRONG"} ${r.first.toFixed(1)}s ${CASES[i].say}\n${r.did.map(d => "        " + d).join("\n")}`); } }));
times.sort((a, b) => a - b); log(`\n${right} of ${all} right. Page or question after ${times[times.length >> 1]?.toFixed(1)}s (median), ${times.at(-1)?.toFixed(1)}s at most.`);
process.exit();
