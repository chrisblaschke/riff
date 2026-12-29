// bun test/extension-mic.ts — isolated Chromium profile, fake mic and a loopback sink. No Riff service.
import { chromium } from "playwright-core";
import { strict as assert } from "node:assert";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { build, ID } from "../extension/build.ts";

const slow = process.argv.includes("--slow");
const native = slow || process.argv.includes("--native") || process.platform === "darwin";
const dir = await mkdtemp(`${tmpdir()}/riff-mic-`), ext = `${dir}/ext`;
let ears = 0, frames = 0;
const sink = Bun.serve({ hostname: "127.0.0.1", port: 0,
	fetch(req, server) {
		if (server.upgrade(req, { data: new URL(req.url).searchParams.has("ear") })) return;
		return new Response("<!doctype html><title>Test</title><body>Sample</body>", { headers: { "Content-Type": "text/html" } });
	},
	websocket: { data: false, open(ws) { if (ws.data) ears++; }, close(ws) { if (ws.data) ears--; }, message(ws, data) { if (ws.data && typeof data !== "string") frames++; } },
});
const site = sink.url.origin;
async function waitFor(check: () => boolean, label: string) {
	for (let i = 0; i < (slow ? 350 : 150); ++i) { if (check()) return; await Bun.sleep(20); }
	assert.fail(`${label}: ${ears} open mic sockets, ${frames} frames`);
}
try {
	const { files } = await build();
	if (native) {
		// Exercise the real worker -> Chrome native messaging pipe on Linux. No
		// browser input device is permitted; only our synthetic host emits PCM.
		files["sw.js"] = 'chrome.runtime.getPlatformInfo = async () => ({os:"mac"});' + files["sw.js"];
		const path = dir + "/host", name = "io.ax0s.riff.page";
		await Bun.write(path, `#!${process.execPath}
function send(m) { const b = Buffer.from(JSON.stringify(m)), n = Buffer.alloc(4); n.writeUInt32LE(b.length); process.stdout.write(Buffer.concat([n,b])); }
setTimeout(() => send({ready:true}), ${slow ? 3250 : 0});
let started = false;
process.stdin.on("data", (b) => {
  if (started) return;
  if (!b.includes('"start":true')) process.exit(1);
  started = true;
  setInterval(() => send({level:0,pcm:Buffer.alloc(640).toString("base64")}),20);
});
process.stdin.on("end",()=>process.exit(0));
`);
		await chmod(path, 0o700);
		await Bun.write(`${dir}/profile/NativeMessagingHosts/${name}.json`, JSON.stringify({ name, path, description: "Fake Riff", type: "stdio", allowed_origins: [`chrome-extension://${ID}/`] }));
	}
	files["manifest.json"] = JSON.stringify({ ...JSON.parse(files["manifest.json"]), host_permissions: ["http://127.0.0.1/*"] });
	for (const [name, file] of Object.entries(files)) await Bun.write(`${ext}/${name}`, file);
	const ctx = await chromium.launchPersistentContext(`${dir}/profile`, { channel: "chromium", headless: true,
		args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, "--use-fake-device-for-media-stream", ...(native ? [] : ["--use-fake-ui-for-media-stream"])],
	});
	try {
		ctx.on("console", m => { if (m.type() === "error") console.error(m.text()); });
		const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
		await worker.evaluate(async site => {
			await chrome.storage.local.set({ on: [site], server: site });
			await chrome.scripting.registerContentScripts([{ id: "test", matches: [`${site}/*`], js: ["page.js"], runAt: "document_start" }]);
		}, site);
		const p = ctx.pages()[0];
		const ready = async () => {
			await waitFor(() => p.frames().some(f => f.url() === `chrome-extension://${ID}/bar.html`), "bar");
			const bar = p.frames().find(f => f.url().endsWith("/bar.html"))!;
			const edit = bar.locator('[data-mode="point"]');
			await edit.waitFor({ timeout: 3000 });
			await edit.click();
			await p.mouse.click(8, 8);
		};
		await p.goto(site); await ready();
		const down = async () => {
			const n = frames;
			await p.keyboard.down("Space");
			await waitFor(() => ears === 1 && frames > n, "start");
			await Bun.sleep(450);
		};
		await down(); await p.keyboard.up("Space"); await waitFor(() => !ears, "release");
		await down(); await p.reload(); await ready(); await p.keyboard.up("Space");
		await waitFor(() => !ears, "reload during hold must release");
		await p.keyboard.press("Space"); await waitFor(() => ears === 1, "tap on");
		const n = frames;
		await p.reload(); await ready(); await waitFor(() => frames > n + 10 && ears === 1, "latched across reload");
		await p.keyboard.press("Space"); await waitFor(() => !ears, "tap off");
		if (native) {
			await rm(dir + "/host");
			const before = frames;
			await p.keyboard.press("Space");
			await p.frames().find(f => f.url().endsWith("/bar.html"))!.getByText("Check Riff.app and its microphone access.").waitFor({ timeout: 3500 });
			assert.equal(frames, before, "missing native host must not open Chrome input");
		}
		console.log(native ? "native" : "web", "PASS hold, release, reload mid-hold, tap across reload, tap off");
	} finally { await ctx.close(); }
} finally { sink.stop(true); await rm(dir, { recursive: true, force: true }); }
