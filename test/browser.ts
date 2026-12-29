// Drives the real studio in Chrome with a recording as the microphone. Usage: bun test/browser.ts <port> <project> <outdir> <wav> <seconds> [typed]
import { chromium } from "playwright-core";
const [port, project, out, wav, seconds, typed] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${wav}%noloop`, "--autoplay-policy=no-user-gesture-required"] });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
p.on("console", m => console.log(`[${m.type()}]`, m.text().slice(0, 300))); p.on("pageerror", e => console.log("PAGE ERROR", e.message));
await p.goto(`http://127.0.0.1:${port}/?p=${project}`);
await p.waitForTimeout(2500);
await p.screenshot({ path: `${out}/0.png` });
if (typed) { await p.keyboard.press("/"); await p.keyboard.type(typed); await p.keyboard.press("Enter"); }
else if (+seconds) await p.click("#mic");
for (let i = 1; i <= 6 && +seconds; i++) { await p.waitForTimeout(+seconds * 1000 / 6); await p.screenshot({ path: `${out}/${i}.png` }); console.log(i, await p.textContent("#line"), "|", await p.textContent("#sub")); }
await b.close();
