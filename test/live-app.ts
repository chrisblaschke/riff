// Riff Live's side of /live, against a private Riff, the real extension in a real Chrome, and a throwaway site.
//   bun test/live-app.ts            what must hold: edit, undo, cancel, a dropped connection, the microphones
//   bun test/live-app.ts speed [n]  how long until the page changes, and whether the change is right
// Riff.app's brain is a script here, and his ChatGPT login writes the edits, on his allowance. CHATGPT=1 skips the script.
// RIFF_LIVE_MODEL picks the model. It never uses Azure, and never touches his Mac or a T3 thread.
import { $ } from "bun";
import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { chromium, type Page } from "playwright-core";
const { build } = await import((process.env.EXTENSION_FROM ?? "..") + "/extension/build.ts") as typeof import("../extension/build.ts"); // or an older copy of Riff's
import { remember } from "../server/apps/find.ts";
import { respond } from "../server/astra.ts";

const CHROME = process.env.CHROME ?? process.env.HOME + "/.cache/ms-playwright/chromium-1260/chrome-linux64/chrome", LOGIN = "simulation@example.invalid";
const HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Bakery</title><link rel="stylesheet" href="/style.css"></head><body>
<header class="top"><a class="logo" href="/">Crumb</a><nav class="menu"><a href="#a">Bread</a><a href="#b">Cakes</a><a href="#c">Visit</a></nav></header>
<main>
<section class="hero"><h1 class="title">Fresh bread every morning</h1><p class="lede">We bake sourdough before sunrise</p><button class="cta">Order now</button><button class="ghost">Our story</button></section>
<section class="plans"><h2>Bread club</h2><div class="cards">
<article class="card"><h3>Solo</h3><p class="price">$20</p><p>One loaf a week</p></article>
<article class="card"><h3>Pair</h3><p class="price">$35</p><p>Two loaves a week</p></article>
<article class="card"><h3>House</h3><p class="price">$50</p><p>Three loaves a week</p></article>
</div></section>
<section class="quotes"><h2>What people say</h2><blockquote>The best rye in town.</blockquote></section>
<section class="news"><h2>Newsletter</h2><p>One email a month.</p></section>
</main>
<footer class="foot"><p class="hours">Closed on Mondays</p></footer>
</body></html>
`, CSS = `:root { --brand: #b4531f; --ink: #222222; }
body { margin: 40px; font-family: Arial, sans-serif; color: var(--ink); }
.top { display: flex; justify-content: space-between; }
.menu { display: flex; gap: 20px; }
.logo { color: var(--brand); font-weight: 700; }
.title { font-size: 48px; margin: 40px 0 12px; }
.lede { font-size: 18px; }
.cta { background: var(--brand); color: #ffffff; padding: 12px 20px; border: 0; border-radius: 4px; }
.ghost { background: transparent; color: var(--ink); padding: 12px 20px; border: 1px solid var(--ink); border-radius: 4px; margin-left: 8px; }
.cards { display: flex; gap: 16px; }
.card { background: #f4f1ea; border-radius: 4px; padding: 20px; flex: 1; }
.price { font-size: 24px; font-weight: 400; }
.foot { margin-top: 40px; color: #555555; }
`;

const scratch = await mkdtemp(process.env.HOME + "/.cache/riff-liveapp-test-"), root = scratch + "/code/site";
await Bun.write(root + "/index.html", HTML); await Bun.write(root + "/style.css", CSS);
await $`git init -q && git add . && git -c user.name=t -c user.email=t@t commit -qm x`.cwd(root);
// Riff finds a local site's folder from the process that serves it, so this one has to run in the throwaway folder, never here.
await Bun.write(scratch + "/serve.ts", 'const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async r => { const p = new URL(r.url).pathname, f = Bun.file(process.cwd() + (p === "/" ? "/index.html" : p)); return await f.exists() ? new Response(f) : new Response("", { status: 404 }); } }); console.log(s.port);');
const site = Bun.spawn([process.execPath, scratch + "/serve.ts"], { cwd: root, stdout: "pipe" }), O = "http://127.0.0.1:" + new TextDecoder().decode((await site.stdout.getReader().read()).value).trim();
await remember(scratch + "/projects", root, O);
const REAL = !!process.env.CHATGPT;
/** Riff.app's brain asks for one scripted page change, then for an undo. Page edits are passed on to the real ChatGPT, and sound is refused. */
const standIn = REAL ? undefined : Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (r, s) => s.upgrade(r) ? undefined : new Response("", { status: 404 }), websocket: { async message(ws, data) {
	const m = JSON.parse(String(data)), said = JSON.stringify(m.input.slice(m.input.findLastIndex((i: any) => i.role === "user"))), tool = (name: string, args: object) => ({ type: "function_call", name, call_id: "k" + Math.random(), arguments: JSON.stringify(args) });
	const items = !m.tools ? undefined : /function_call_output/.test(said) ? [] : /take that back/.test(said) ? [tool("undo_page", { last: true })] : /52 pixels/.test(said) ? [tool("page", { ops: "css .title { font-size: 52px; }", last: true })] : [];
	if (!items) try {
		if (/"input_audio"/.test(JSON.stringify(m.input))) throw new Error("No listening here");
		let sent = 0;
		const r = await respond({ items: m.input, model: m.model, effort: m.reasoning?.effort, onText: all => { ws.send(JSON.stringify({ type: "response.output_text.delta", delta: all.slice(sent) })); sent = all.length; } });
		return void ws.send(JSON.stringify({ type: "response.completed", response: { usage: r.usage, service_tier: r.tier } }));
	} catch (e) { return void ws.send(JSON.stringify({ type: "error", error: { message: (e as Error).message } })); }
	for (const item of items) ws.send(JSON.stringify({ type: "response.output_item.done", item }));
	ws.send(JSON.stringify({ type: "response.completed", response: { usage: {} } }));
} } });
const log = scratch + "/log", server = Bun.spawn([process.execPath, "server/index.ts"], { stdout: "pipe", stderr: Bun.file(log), env: { ...process.env, NODE_ENV: "production", ...(standIn && { RIFF_ASTRA_URL: `ws://127.0.0.1:${standIn.port}` }), PORT: "0", RIFF_USERS: LOGIN, RIFF_PROJECTS: scratch + "/projects",
	RIFF_CODE_ROOTS: scratch + "/code", RIFF_MAC_STATE: scratch + "/state", RIFF_MAC_HOST: "nowhere.invalid", RIFF_OPEN: "0", RIFF_T3_TOKEN_PATH: scratch + "/none.json" } });
const until = async (f: () => unknown, what: string, ms = 20_000) => { for (const end = Date.now() + ms; !await f(); await Bun.sleep(10)) if (Date.now() > end) throw new Error("Never: " + what); };
let port = "", printed = "";
void (async () => { for await (const b of server.stdout) printed += new TextDecoder().decode(b); })();
await until(() => port = /127\.0\.0\.1:(\d+)/.exec(printed)?.[1] ?? "", "a server");
const R = `http://127.0.0.1:${port}`;

const { files } = await build(), ext = scratch + "/ext";
for (const f in files) await Bun.write(`${ext}/${f}`, files[f]);
await Bun.write(ext + "/manifest.json", JSON.stringify({ ...await Bun.file(ext + "/manifest.json").json(), host_permissions: ["http://127.0.0.1/*"] }));
const chrome = await chromium.launchPersistentContext(scratch + "/profile", { executablePath: CHROME, headless: false, viewport: { width: 1200, height: 900 }, args: ["--headless=new", `--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
const sw = chrome.serviceWorkers()[0] ?? await chrome.waitForEvent("serviceworker");
await sw.evaluate(async ([O, R]) => { const c = (globalThis as any).chrome; await c.storage.local.set({ on: [O], server: R });
	await c.scripting.registerContentScripts([{ id: "h", matches: ["http://127.0.0.1/*"], js: ["hook.js"], world: "MAIN", runAt: "document_start" }, { id: "p", matches: ["http://127.0.0.1/*"], js: ["page.js"], runAt: "document_start" }]); }, [O, R]);

type Look = Record<string, any>;
/** What's on the page, and when that last changed. */
const watch = (p: Page) => p.evaluate(() => {
	const seen = (e: Element) => (e as HTMLElement).getClientRects().length > 0, all = (s: string) => [...document.querySelectorAll(s)].filter(seen), css = (e: Element | undefined, k: string) => e ? getComputedStyle(e).getPropertyValue(k) : "";
	const read = () => ({ h1: css(all("h1")[0], "font-size"), h1Color: css(all("h1")[0], "color"), h1Font: css(all("h1")[0], "font-family"), title: all("h1")[0]?.textContent, lede: css(all(".lede")[0], "font-size"),
		buttons: all("main button").map(b => `${b.textContent!.trim()} ${css(b, "background-color")}`), logo: css(all(".logo")[0], "color"), gap: css(all(".cards")[0], "column-gap"),
		cards: all(".card").map(c => ({ text: c.textContent!.replace(/\s+/g, " ").trim(), radius: css(c, "border-top-left-radius"), bg: css(c, "background-color"), pad: css(c, "padding-top"), price: css(c.querySelector(".price") ?? undefined, "font-weight") })),
		h2: all("h2").map(h => h.textContent!.trim()), hours: all(".hours")[0]?.textContent, hoursColor: css(all(".hours")[0], "color") });
	const w = (window as any).look = { now: read(), first: 0 }; let was = JSON.stringify(w.now);
	(function tick() { const now = read(), s = JSON.stringify(now); if (s !== was) { w.first ||= Date.now(); was = s; w.now = now; } requestAnimationFrame(tick); })();
});
const look = (p: Page): Promise<{ now: Look; first: number }> => p.evaluate(() => (window as any).look);

type Got = Record<string, any>;
function app(path = "/live") {
	const got: Got[] = [], results = new Map<string, Got>(), front = { app: "Google Chrome", url: O + "/?private=1" };
	const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { "tailscale-user-login": LOGIN } } as any);
	const a = { ws, got, results, front, talking: false, waiting: [] as string[], closed: 0, send: (m: object) => ws.send(JSON.stringify(path === "/mac" ? { gen: 1, ...m } : m)),
		settle(id: string) { a.send({ type: "settled", id, typed: false, front: a.front }); }, quiet() { a.talking = false; for (const id of a.waiting.splice(0)) a.settle(id); },
		n: 0, call(name: string, args: object, more = {}) { const id = `c${++a.n}`; a.send({ type: "call", id, name, arguments: args, front: a.front, ...more }); return id; },
		async result(id: string) { await until(() => results.has(id), "a result for " + id, 60_000); return results.get(id)!; }, async do(name: string, args = {}, more = {}) { return a.result(a.call(name, args, more)); } };
	ws.onmessage = e => { if (typeof e.data !== "string") return; const m = JSON.parse(e.data); got.push(m); if (m.type === "result") results.set(m.id, m); if (m.type === "front") a.send({ type: "front", id: m.id, front: a.front }); if (m.type === "settle") a.talking ? a.waiting.push(m.id) : a.settle(m.id); };
	ws.onclose = e => { a.closed = e.code; };
	return a;
}
const source = async () => (await Bun.file(root + "/index.html").text()) + (await Bun.file(root + "/style.css").text()), clean = HTML + CSS;
let failed = 0;
try {
	const p = await chrome.newPage(); await p.goto(O + "/?private=1"); await watch(p);
	const live = app(); await until(() => live.ws.readyState === 1, "a connection");
	live.send({ type: "hello", build: "test" }); await until(() => live.got.some(m => m.type === "tools"), "the tools");
	live.send({ type: "session", on: true });
	await until(async () => (await live.do("undo_page")).output.startsWith("The newest"), "the page in Riff");
	const homes = await $`grep -rhoE '"root": ?"[^"]*"' ${scratch}/projects`.nothrow().text(); assert(homes.includes(root) && homes.trim().split("\n").every(l => l.includes(root)), "Riff picked another folder: " + homes);
	const back = async (why: string) => { await until(async () => (await live.do("undo_page")).status === "failed", why); await until(async () => await source() === clean, "the source back after " + why); await p.waitForTimeout(700); };
	const hover = async (sel?: string) => { if (sel) await p.locator(sel).first().hover(); else await p.mouse.move(1190, 5); await p.waitForTimeout(120); };

	if (process.argv[2] === "speed") {
		const rgb = (s: string) => (s.match(/[\d.]+/g) ?? []).map(Number), dark = (s: string) => { const [r, g, b] = rgb(s); return g > r && g > b && g < 150; };
		const cases: { say: string; at?: string; target?: string; ok: (n: Look, was: Look) => boolean }[] = [
			{ say: "Make the main heading 60 pixels", ok: n => n.h1 === "60px" },
			{ say: "Make this dark green", at: ".cta", target: "the button Order now", ok: n => dark(n.buttons[0].replace(/^\D*/, "")) && /rgba\(0, 0, 0, 0\)/.test(n.buttons[1]) },
			{ say: "Make the line under the heading a bit bigger", ok: n => parseFloat(n.lede) > 18 && parseFloat(n.lede) <= 26 },
			{ say: "Change 'Closed on Mondays' to 'Open every day'", ok: n => /^Open every day$/i.test(n.hours) },
			{ say: "More space between the three cards", ok: n => parseFloat(n.gap) > 16 },
			{ say: "Make the corners of the cards rounder", ok: n => n.cards.every((c: Look) => parseFloat(c.radius) > 4) },
			{ say: "Make just this card pale yellow", at: ".card:nth-child(2)", target: "the card Pair", ok: (n, w) => n.cards[1].bg !== w.cards[1].bg && n.cards[0].bg === w.cards[0].bg && n.cards[2].bg === w.cards[2].bg && rgb(n.cards[1].bg)[2] < rgb(n.cards[1].bg)[0] },
			{ say: "Remove the newsletter section", ok: n => n.h2.join() === "Bread club,What people say" },
			{ say: "Move what people say above the bread club", ok: n => n.h2.join() === "What people say,Bread club,Newsletter" },
			{ say: "Add a fourth card called Family, 80 dollars, five loaves a week", ok: n => n.cards.length === 4 && /Family.*80.*five loaves/i.test(n.cards[3].text) },
			{ say: "Make the brand colour teal", ok: (n, w) => n.logo !== w.logo && rgb(n.logo)[1] > rgb(n.logo)[0] && n.buttons[0] !== w.buttons[0] },
			{ say: "Put the prices in bold", ok: n => n.cards.every((c: Look) => +c.price >= 600) },
			{ say: "Make the heading navy and use Georgia for it", ok: n => /georgia/i.test(n.h1Font) && rgb(n.h1Color)[2] > rgb(n.h1Color)[0] },
			{ say: "Rename this to Meet the bakers", at: ".ghost", target: "the button Our story", ok: n => n.buttons[1].startsWith("Meet the bakers") && n.buttons[0].startsWith("Order now") },
			{ say: "Half the padding on the cards", ok: n => n.cards.every((c: Look) => c.pad === "10px") },
		];
		const first: number[] = [], done: number[] = [], stats = (a: number[]) => { a.sort((x, y) => x - y); return { median: a[a.length >> 1], worst: a.at(-1), n: a.length }; };
		let right = 0, tries = 0;
		for (let round = 0; round < (+process.argv[3] || 1); round++) for (const c of cases.filter(c => !process.argv[4] || new RegExp(process.argv[4]).test(c.say))) {
			await hover(c.at); await p.evaluate(() => { (window as any).look.first = 0; });
			live.got.length = 0; const was = (await look(p)).now, t = Date.now(), r = await live.do("edit_page", { change: c.say, target: c.target ?? "" }, { said: c.say }), end = Date.now() - t;
			if (/^Still/.test(r.output)) await until(async () => (await look(p)).first, "a slow change", 60_000).catch(() => {});
			await p.waitForTimeout(400); if (/being written/.test(r.output)) await until(async () => (await look(p)).first, "the new code", 60_000).catch(() => {});
			const seen = await look(p), ok = c.ok(seen.now, was), saved = await source() !== clean || await until(async () => await source() !== clean, "a save").then(() => true, () => false);
			tries++; if (ok && saved) right++; if (seen.first) first.push(seen.first - t); done.push(end);
			console.log(ok && saved ? "ok  " : "BAD ", String(seen.first ? seen.first - t : "-").padStart(5), String(end).padStart(6), c.say, ok && saved ? "" : `\n     ${r.output} saved:${saved} ${live.got.filter(m => m.type === "note").map(m => m.text).join(" | ")}`);
			await back(c.say);
		}
		console.log(JSON.stringify({ model: process.env.RIFF_LIVE_MODEL ?? "astra", right, tries, firstChange: stats(first), result: stats(done) }));
	} else {
		const check = async (what: string, f: () => Promise<unknown>) => { try { await f(); console.log("ok   " + what); } catch (e) { failed++; console.log("BAD  " + what + "\n     " + (e as Error).message); } };
		const size = async () => (await look(p)).now.h1, on = async (px: string) => until(async () => await size() === px, "a heading of " + px);
		await check("no origin, no other login", async () => {
			for (const h of [{ "tailscale-user-login": "someone@example.invalid" }, { "tailscale-user-login": LOGIN, origin: O }, {}]) { const r = await fetch(R + "/live", { headers: { ...h, upgrade: "websocket", connection: "Upgrade" } as any }); assert.equal(r.status, 403); }
		});
		await check("tools have no enum", async () => assert(!JSON.stringify(live.got.find(m => m.type === "tools")).includes('"enum"')));
		await check("shown while he's talking, saved once he stops", async () => {
			live.talking = true; const id = live.call("edit_page", { change: "Make the main heading 60 pixels" });
			await on("60px"); await until(() => live.waiting.length, "settle"); await Bun.sleep(400);
			assert.equal(await source(), clean); assert(!live.results.has(id));
			live.quiet(); const r = await live.result(id); assert.equal(r.status, "succeeded", r.output); await until(async () => (await source()).includes("60px"), "the save"); console.log("     " + r.output);
		});
		await check("undo", async () => { assert.match((await live.do("undo_page")).output, /^Undid/); await until(async () => await source() === clean, "the old source"); await on("48px"); });
		await check("cancel by id takes it off and saves nothing", async () => {
			live.talking = true; const id = live.call("edit_page", { change: "Make the main heading 70 pixels" }); await on("70px"); live.send({ type: "cancel", id });
			assert.equal((await live.result(id)).status, "failed"); await on("48px"); live.waiting = []; live.talking = false; await Bun.sleep(600); assert.equal(await source(), clean);
		});
		await check("cancel before the model answers", async () => { const id = live.call("edit_page", { change: "Make the main heading 71 pixels" }); await Bun.sleep(150); live.send({ type: "cancel" }); assert.equal((await live.result(id)).status, "failed"); await Bun.sleep(3500); assert.equal(await size(), "48px"); assert.equal(await source(), clean); });
		await check("another page in front when he stops", async () => {
			live.talking = true; const id = live.call("edit_page", { change: "Make the main heading 72 pixels" }); await on("72px"); live.front = { ...live.front, url: O + "/elsewhere" }; live.quiet();
			const r = await live.result(id); live.front = { ...live.front, url: O + "/?private=1" }; if (/^Still/.test(r.output)) await until(() => live.got.some(m => m.type === "note" && /another page/.test(m.text)), "a note that it wasn't kept"); else assert.match(r.output, /another page/); await on("48px"); assert.equal(await source(), clean);
		});
		await check("asked for versions, it makes one change and leaves nothing open", async () => {
			const r = await live.do("edit_page", { change: "Show me three versions of the main heading's colour: navy, dark green and maroon" }); console.log("     " + r.output.replaceAll("\n", "\n     "));
			assert.equal(r.status, "succeeded", r.output); assert(!live.got.find(m => m.type === "tools")!.tools.some((t: any) => t.name === "show_version")); await until(async () => await source() !== clean, "the save");
			assert.match((await live.do("undo_page")).output, /^Undid/); await until(async () => await source() === clean, "one undo to take it all back");
		});
		await check("Riff.app stops listening while Riff Live is on, and comes back", async () => {
			const mac = app("/mac"); await until(() => mac.ws.readyState === 1, "the Mac app"); mac.send({ type: "hello", can: ["end"] });
			mac.send({ type: "listen", on: true, resume: true }); await until(() => mac.got.some(m => m.type === "end"), "end for Riff.app"); assert(!live.got.some(m => m.type === "end"));
			mac.send({ type: "listen", on: true }); mac.send({ type: "listen", on: true, resume: true }); await until(() => live.got.some(m => m.type === "end"), "end for Riff Live");
			assert.equal((await live.do("undo_page")).output, "No session is on."); live.send({ type: "session", on: true }); await until(() => mac.got.filter(m => m.type === "end").length === 2, "a second end"); mac.ws.close();
		});
		await check("Stop and undo in one app leave the other's saved change alone", async () => {
			const mac = app("/mac"), view = { window: { ...live.front, id: 7 }, controls: [], complete: true }; await until(() => mac.ws.readyState === 1, "the Mac app");
			mac.ws.addEventListener("message", e => { if (typeof e.data !== "string") return; const m = JSON.parse(e.data); if (m.type === "call") mac.send({ type: "reply", id: m.id, reply: m.call.message === "see" ? { ...view, address: m.call.address } : { pictures: [], status: "done", outcomes: [] } }); });
			mac.send({ type: "hello", can: ["end"] }); mac.send({ type: "listen", on: true }); mac.send({ type: "view", why: "speech", n: 1, front: view, pictures: [] });
			mac.send({ type: "typed", text: "Make the main heading 52 pixels" }); await on("52px"); await until(async () => (await source()).includes("52px"), "Riff.app's save");
			live.send({ type: "session", on: true }); await until(() => mac.got.some(m => m.type === "end"), "end for Riff.app");
			assert.match((await live.do("undo_page")).output, /wasn't made with edit_page/); live.send({ type: "cancel" }); await Bun.sleep(500); assert((await source()).includes("52px")); assert.equal(await size(), "52px");
			const r = await live.do("edit_page", { change: "Make the main heading 66 pixels" }); assert.equal(r.status, "succeeded", r.output); await until(async () => (await source()).includes("66px"), "Riff Live's save");
			live.got.length = 0; mac.send({ type: "listen", on: true }); await until(() => live.got.some(m => m.type === "end"), "end for Riff Live"); mac.send({ type: "typed", text: "take that back" }); await Bun.sleep(1500); mac.ws.send(JSON.stringify({ gen: 2, type: "user", did: "stop" })); await Bun.sleep(700);
			assert((await source()).includes("66px"), "Riff.app undid Riff Live's change"); assert.equal(await size(), "66px"); mac.ws.close();
			live.send({ type: "session", on: true }); assert.equal((await live.do("undo_page")).status, "succeeded"); await until(async () => (await source()).includes("52px"), "Riff.app's value back");
			await Bun.write(root + "/index.html", HTML); await Bun.write(root + "/style.css", CSS); await p.reload(); await watch(p); await Bun.sleep(1500);
		});
		await check("another record at the same address is another page", async () => {
			await p.evaluate(`history.pushState({}, "", "/?private=2"); document.body.append(" ")`); await Bun.sleep(1000);
			assert.match((await live.do("undo_page")).output, /can't tell which page/);
			live.front = { ...live.front, url: O + "/?private=2" }; assert.match((await live.do("undo_page")).output, /newest change|Undid/); live.front = { ...live.front, url: O + "/?private=1" };
			await p.goto(O + "/?private=1"); await watch(p); await Bun.sleep(1500);
		});
		await check("a dropped connection takes the unsaved change off", async () => {
			const was = await size(), old = await source(); live.talking = true; live.call("edit_page", { change: "Make the main heading 74 pixels" }); await on("74px"); live.ws.close(); await on(was); await Bun.sleep(500); assert.equal(await source(), old);
		});
		await check("a second Mac takes over, without a fight", async () => {
			const a = app(); await until(() => a.ws.readyState === 1, "one"); const b = app(); await until(() => a.closed, "one closed"); assert.equal(a.closed, 4001); b.ws.close();
		});
	}
} catch (e) { failed++; console.error(e, "\n", (await Bun.file(log).text()).slice(-1500), printed.slice(-1500)); }
finally { standIn?.stop(true); await chrome.close().catch(() => {}); server.kill(); await server.exited; site.kill(); await rm(scratch, { recursive: true, force: true }); }
process.exit(failed ? 1 : 0);
