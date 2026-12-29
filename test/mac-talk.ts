// A spoken conversation through the real extension and a stand-in Mac: run test/mac-talk.sh, then bun test/mac-talk.ts page|mac|cut|after.
// `after` follows `cut` and a server restart, and starts a real T3 job.
import { chromium } from "playwright-core";
import { speak } from "../server/pocket.ts";
const F = "/tmp/qq/code/site/index.html", O = "http://127.0.0.1:18491", T0 = Date.now();
const c = await chromium.launchPersistentContext("/tmp/qq/prof" + Date.now(), { executablePath: chromium.executablePath(), headless: false, viewport: { width: 1200, height: 800 }, args: ["--headless=new", "--disable-extensions-except=/tmp/qq/ext", "--load-extension=/tmp/qq/ext"] });
const sw = c.serviceWorkers()[0] ?? await c.waitForEvent("serviceworker");
await sw.evaluate(async (O: string) => { const ch = (globalThis as any).chrome; await ch.storage.local.set({ on: [O], server: "http://127.0.0.1:18490" }); await ch.scripting.registerContentScripts([{ id: "h", matches: ["http://127.0.0.1/*"], js: ["hook.js"], world: "MAIN", runAt: "document_start" }, { id: "p", matches: ["http://127.0.0.1/*"], js: ["page.js"], runAt: "document_start" }]); }, O);
const p = await c.newPage(); await p.goto(O + "/"); await p.waitForTimeout(4000);
const look = () => p.evaluate(() => [...document.querySelectorAll("h1,p,button,a")].map(e => `${e.textContent!.slice(0, 26)} ${getComputedStyle(e).fontSize} ${getComputedStyle(e).color.replace(/ /g, "")} ${e.tagName === "BUTTON" ? getComputedStyle(e).backgroundColor.replace(/ /g, "") : ""}`));
const chrome = { app: "Google Chrome", id: 77, url: O + "/" }, notes = { app: "Notes", id: 78 }; let front: any = chrome, n = 0, ended = 0, firstDo = 0, shown = 0;
const mac = new WebSocket("ws://127.0.0.1:18490/mac", (process.env.RIFF_USERS ? { headers: { "tailscale-user-login": process.env.RIFF_USERS.split(",")[0].trim() } } : {}) as any); const send = (m: object) => mac.send(JSON.stringify({ gen: 1, ...m }));
const at = () => ended ? ((performance.now() - ended) / 1000).toFixed(1) : "-";
const controls = () => front === chrome ? ['k1 staticText "Fresh bread every morning" [40,40 900x40] readOnly', 'k2 staticText "We bake sourdough before sunrise" [40,110 900x20] readOnly', 'k3 button "Order now" [40,190 90x24]'] : ['k9 button "New Note" [10,10 30x30]', 'k8 textArea ="" [200,60 600x500] focused'];
mac.onmessage = e => { if (typeof e.data !== "string") return; const m = JSON.parse(e.data); if (/caption|question/.test(m.type) && (m.text || m.question)) console.log(`   ${at()} ${m.from ?? "ask"}: ${m.text ?? m.question} ${m.options?.join(" / ") ?? ""}`);
	if (m.type !== "call") return; const r = (reply: object, d = 60) => setTimeout(() => send({ type: "reply", id: m.id, reply }), d);
	if (m.call.message === "see") r(m.call.address ? { window: front, address: true } : { window: front, complete: true, count: 2, controls: controls() }); else if (m.call.message === "look") r({ pictures: [] });
	else if (m.call.message === "draw") { console.log(`   ${at()} DRAW ${JSON.stringify(m.call.marks)}`); r({ drawn: m.call.marks.length }); }
	else if (m.call.message === "do") { firstDo ||= performance.now() - ended; console.log(`   ${at()} DO ${JSON.stringify(m.call.steps)}`); for (const s of m.call.steps) if (s.act === "open") front = s.app === "Notes" ? notes : chrome; r({ status: "done", outcomes: m.call.steps.map((_: any, step: number) => ({ status: "done", step })), left: 0 }, 120); } };
await new Promise(r => mac.onopen = r); send({ type: "hello", apps: [{ name: "Notes" }, { name: "Google Chrome", running: true }, { name: "Draw Studio" }, { name: "LM Studio" }] }); send({ type: "listen", on: true }); await p.waitForTimeout(1500);
const view = () => send({ type: "view", why: "speech", n: ++n, front: { window: front, controls: controls() } });
async function pcmOf(words: string) { const b: Buffer[] = []; for await (const x of speak(words, new AbortController().signal)) b.push(Buffer.from(x.buffer, x.byteOffset, x.byteLength)); const a = Buffer.concat(b), s = new Int16Array(a.buffer, a.byteOffset, a.length / 2), o = new Int16Array(Math.floor(s.length / 1.5)); for (let i = 0; i < o.length; i++) o[i] = s[Math.floor(i * 1.5)]; return o; }
/** "a | 900 | b" speaks a, is quiet for 900 ms, speaks b. */
async function say(words: string, sel?: string, wait = 11000, key?: () => Promise<void>) {
	const seg = words.split("|").map(x => x.trim()), bits = await Promise.all(seg.map(x => /^\d+$/.test(x) ? new Int16Array(+x * 16) : pcmOf(x)));
	console.log("\nYOU: " + words); await p.mouse.move(600, 700); if (sel) { const b = (await p.locator(sel).first().boundingBox())!; await p.mouse.move(b.x + 20, b.y + b.height / 2, { steps: 3 }); } await p.waitForTimeout(250);
	view(); const len = bits.reduce((a, b) => a + b.length, 0), all = new Int16Array(Math.ceil((len + 6400) / 320) * 320); let o = 3200; for (const b of bits) { all.set(b, o); o += b.length; }
	const was = (await look()).join(); ended = 0; firstDo = shown = 0; const t0 = performance.now(); for (let i = 0; i < all.length; i += 320) { mac.send(all.slice(i, i + 320)); await Bun.sleep(Math.max(0, i / 16 - (performance.now() - t0))); if (!ended && i >= o) ended = performance.now(); } ended ||= performance.now();
	const quiet = setInterval(() => mac.send(new Int16Array(320)), 20); await key?.();
	while (performance.now() - ended < wait) { if (!shown && (await look()).join() !== was) { shown = performance.now() - ended; console.log(`   ${at()} PAGE CHANGED`); } await Bun.sleep(40); } clearInterval(quiet);
	const now = await look(), old = was; console.log("   =>", now.filter(x => !old.includes(x)).join(" | ") || "(page same)");
}
const pick = process.argv[2] ?? "page";
if (pick === "page") {
	await say("Make this headline smaller.", "h1"); await say("Hmm, a bit bigger than that.", "p.note"); await say("Do the same to the line underneath it.", "a");
	await say("Make the order button | 1200 | dark green.", "h1"); await say("And make this | 700 | um, | 900 | say open every day.", "p.note"); await say("No, put that one back how it was.", "h1");
	await say("Undo that."); await say("And the one before that."); await say("What have you changed so far?");
} else if (pick === "mac") {
	await say("Open Notes."); await say("Write a shopping list with milk and eggs."); await say("Open studio."); await say("The Draw one."); await say("Go back to Chrome."); await say("Click the order now button."); await say("Where do I click to order?");
	await say("Which branch is the Riff code on, in my code folder?", undefined, 16000); await say("And what was the last commit there?", undefined, 16000);
}
if (pick === "cut") {
	await say("Make this headline bright red.", "h1", 1500); await say("No sorry, I meant blue.", "h1");
	await say("Count slowly to thirty in the shell with sleep.", undefined, 5000); await say("Actually never mind, just make the button bigger.", "h1");
	await say("Make the headline, | 2600 | uh, | 1500 | twice as big.", "h1");
}
if (pick === "undo") {
	await say("Make this headline green.", "h1"); await say("Now make this one bold.", "p.note"); await say("Undo that."); await say("And the one before that."); await say("What have you changed so far?");
}
if (pick === "after") { await say("What did I ask you to do to the button?"); await say("Fix the broken thing.", undefined, 7000); await say("Give this to your T3 agent. Have it reply with the number of folders in tilde slash code, and change nothing.", undefined, 60000); }
await Bun.sleep(300); console.log("\nFILE DIFF\n" + Bun.spawnSync(["git", "diff", "-U0"], { cwd: "/tmp/qq/code/site" }).stdout.toString().split("\n").filter(l => /^[-+][^-+]/.test(l)).join("\n"));
await p.setViewportSize({ width: 800, height: 900 }); await c.setExtraHTTPHeaders({}); await p.goto("http://127.0.0.1:18490/chat"); await p.waitForTimeout(1200); await p.screenshot({ path: "/tmp/qq/chat.png" });
await c.close(); process.exit();
