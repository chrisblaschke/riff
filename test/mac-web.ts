// bun test/mac-web.ts [--timing | --question]. Real server on an ephemeral loopback port, real
// speech and Astra, disposable site. No browser, hardware or deployed page.
import { $ } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import { ID } from "../extension/build.ts";
import { remember } from "../server/apps/find.ts";
import { speak } from "../server/pocket.ts";
import { strict as assert } from "node:assert";

const scratch = await mkdtemp(process.env.HOME + "/.cache/riff-mac-site-"), site = "https://riff.invalid", url = site + "/guide";
const dir = scratch + "/projects", root = scratch + "/site", file = root + "/index.html";
const html = '<main>\n<h1 class="title">Hello</h1>\n<h1>Keep me</h1>\n</main>\n';
await Bun.write(file, html);
await $`git init -q && git add index.html && git -c user.name=t -c user.email=t@t commit -qm x`.cwd(root);
await remember(dir, root, site);

const login = "simulation@example.invalid";
const server = Bun.spawn([process.execPath, "server/index.ts"], { env: { ...process.env, PORT: "0", RIFF_PROJECTS: dir, RIFF_USERS: login }, stdout: "pipe", stderr: "inherit" });
const within = async (check: () => boolean | Promise<boolean>, why: string) => {
	const until = Date.now() + 25000;
	while (!await check()) { if (Date.now() > until) throw Error(why); await Bun.sleep(20); }
};
try {
	const start = await server.stdout.getReader().read();
	const port = /127\.0\.0\.1:(\d+)/.exec(new TextDecoder().decode(start.value))?.[1];
	assert(port && !["18470", "8475"].includes(port));
	async function connect(path: string, receive: (m: any) => void) {
		const headers = { "tailscale-user-login": login, ...(path !== "/mac" && { origin: "chrome-extension://" + ID }) };
		const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers } as any);
		ws.onmessage = e => { if (typeof e.data === "string") receive(JSON.parse(e.data)); };
		await within(() => ws.readyState === 1, "socket");
		return ws;
	}
	const macFrames: any[] = [], connected: boolean[] = [], history: number[] = [];
	let speech = 0, edits = 0, docs = 0;
	let end = 0, first = 0, caption = 0;
	const page = await connect("/ws?tab=77&site=" + site, m => {
		if (m.type === "mac") connected.push(m.connected);
		if (m.type === "doc") {
			docs++;
			if (end && !first && m.edits?.length) first = Math.round(performance.now() - end);
		}
		if (m.type === "state" && m.state === "hearing") speech++;
		if (m.type === "history") history.push(m.items.length);
		if (m.type === "heard") edits++;
		if (m.type === "query") sendPage({ type: "page", m: { type: "reply", ask: m.ask, facts: m.ops?.map(() => ({ el: { id: "h2", tag: "h1", cls: "title", text: "Hello", html: '<h1 class="title">Hello</h1>', url: "/", nth: [0, 2], chain: [] }, n: 1, from: "Hello" })) } });
	});
	function sendPage(m: object) { page.send(JSON.stringify(m)); }
	await within(() => docs > 0, "site join");
	sendPage({ type: "page", m: { type: "here" } });
	sendPage({ type: "page", m: { type: "outline", text: '<h1 @h2>Hello\n<h1 @h3>Keep me', url: url + "?draft=1#here" } });
	sendPage({ type: "pointer", id: "h2", what: "h1 @h2 Hello" });
	const mac = await connect("/mac", m => {
		macFrames.push(m);
		if (m.type === "caption") {
			if (m.from === "you" && !caption) caption = Math.round(performance.now() - end);
			console.log(m.from, m.text);
		}
		if (m.type === "call" && m.call.message === "see" && m.call.address)
			send({ type: "reply", id: m.id, reply: { address: true, window: { id: 77, app: "Google Chrome", url } } });
		if (m.type === "call" && m.call.message === "do") send({ type: "reply", id: m.id, reply: { status: "done", outcomes: [{ step: 0, status: "done" }] } });
	});
	function send(m: object) { mac.send(JSON.stringify({ gen: 1, ...m })); }
	send({ type: "hello" }); send({ type: "listen", on: true });
	await within(() => connected.at(-1) === true, "Mac on");
	const ear = await connect("/ws?ear=1&site=" + site, () => {});
	const calls = () => macFrames.filter(m => m.call?.message === "do");
	let n = 0;
	function view() {
		send({ type: "view", why: "speech", n: ++n, front: { window: { id: 77, app: "Google Chrome", url }, controls: ['k1 heading "Hello" [20,30 90x30]', 'k2 heading "Keep me" [40,130 80x30]'] } });
		send({ type: "point", at: { window: { id: 77 }, control: 'k1 heading "Hello" [20,30 90x30]', point: [30,35] } });
	}
	async function say(words: string) {
		if (!first) caption = 0; // caption and document arrive on independent sockets
		const parts: Buffer[] = [];
		for await (const p of speak(words, new AbortController().signal)) parts.push(Buffer.from(p.buffer, p.byteOffset, p.byteLength));
		const b = Buffer.concat(parts), src = new Int16Array(b.buffer, b.byteOffset, b.length / 2);
		const pcm = new Int16Array(320 * (45 + Math.ceil(src.length/480)));
		for (let i=0; i < src.length/1.5; i++) pcm[i+6400] = src[Math.floor(i*1.5)];
		view();
		const last = pcm.findLastIndex(v => Math.abs(v) > 300);
		for (let i = 0; i < pcm.length; i+=320) {
			if (i <= last && last < i + 320) end = performance.now() + (last - i) / 16;
			const frame = pcm.slice(i, i + 320);
			mac.send(frame); ear.send(frame); await Bun.sleep(20);
		}
	}
	const followUp = process.argv.includes("--question");
	if (followUp) {
		await say("Change this heading.");
		await within(() => macFrames.some(m => m.type === "question" && m.question), "Mac question");
		assert.equal(await Bun.file(file).text(), html);
		await say("Call it Welcome.");
	} else if (process.argv.includes("--long")) {
		await say("Please change this heading right here to the word Welcome, and leave the other heading exactly as it is, thank you.");
		await within(() => macFrames.some(m => m.call?.address), "fresh address after a long sentence");
	} else await say("Change this heading to Welcome.");
	await within(async () => />welcome</i.test(await Bun.file(file).text()), "heading edit");
	assert((await Bun.file(file).text()).includes(">Keep me<"));
	await within(() => macFrames.some(m => m.text?.startsWith("Saved:")), "Mac result");
	assert(!macFrames.some(m => m.text?.includes("problem saving")));
	assert.equal(calls().length, 0); assert.equal(speech, 0); assert.equal(edits, followUp ? 2 : 1);
	assert.equal(history.at(-1), 1);
	assert(first && caption);
	console.log(JSON.stringify({ caption, first }));
	if (!process.argv.includes("--timing")) {
		view(); send({ type: "typed", text: "Undo" });
		await within(async () => await Bun.file(file).text() === html, "website undo");
		await say("Click this heading.");
		await within(() => calls().length > 0, "Mac click");
		assert.equal(calls().length, 1); assert.equal(calls()[0].call.steps[0].on, "k1");
		assert.equal(edits, followUp ? 2 : 1); assert.equal(speech, 0);
		send({ type: "listen", on: false });
		await within(() => connected.length === 3, "Mac off");
		assert.deepEqual(connected, [false, true, false]);
		console.log("PASS: one pointer-bound edit, Mac result, site Undo, one Mac click; simultaneous ear ignored.");
	}
} finally {
	server.kill(); await server.exited; await rm(scratch, { recursive: true, force: true });
}
process.exit(0);
