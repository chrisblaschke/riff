// One osascript kept running on his Mac over one ssh connection. Starting both for every call cost 0.3 s at home and over a
// second away from it; now a call is one trip there and back plus what it does.
import { MAC } from "../owner.ts";
export { MAC };
export const quoted = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
// Numbers from Objective-C can arrive as text, so an ended input is only "0" until it's made a number: without the +, this spins forever.
const LOOP = `const app = Application.currentApplication(); app.includeStandardAdditions = true;
const IN = $.NSFileHandle.fileHandleWithStandardInput, OUT = $.NSFileHandle.fileHandleWithStandardOutput;
for (let buf = "";;) {
	const d = IN.availableData; if (!(+d.length > 0)) break;
	buf += ObjC.unwrap($.NSString.alloc.initWithDataEncoding(d, 4));
	for (let i; (i = buf.indexOf("\\n")) >= 0;) {
		const q = JSON.parse(buf.slice(0, i)), r = { id: q.id }; buf = buf.slice(i + 1);
		try { r.out = (0, eval)("(() => {" + q.code + "})()"); } catch (e) { r.error = String(e); }
		OUT.writeData($.NSString.alloc.initWithUTF8String(JSON.stringify(r) + "\\n").dataUsingEncoding(4));
	}
}`;
type Call = { code: string; ms: number; ok: (out: any) => void; no: (e: Error) => void };
export class Warm {
	#p?: ReturnType<typeof this.start>; #calls: Call[] = []; #late?: Timer; #n = 0;
	private start() {
		const p = Bun.spawn(["ssh", "-o", "ConnectTimeout=5", "-o", "BatchMode=yes", "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=2", MAC, "osascript -l JavaScript -e " + quoted(LOOP)], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
		void (async () => {
			let buf = ""; const text = new TextDecoder();
			try {
				for await (const part of p.stdout) {
					buf += text.decode(part, { stream: true });
					for (let i; (i = buf.indexOf("\n")) >= 0;) { const r = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (this.#p !== p || r.id !== this.#n) continue; clearTimeout(this.#late); const c = this.#calls.shift(); this.next(); r.error ? c?.no(new Error(r.error)) : c?.ok(r.out); }
				}
			} catch { /* cut off */ }
			if (this.#p === p) this.stop();
		})();
		return p;
	}
	stop() { const p = this.#p; this.#p = undefined; clearTimeout(this.#late); for (const c of this.#calls.splice(0)) c.no(new Error("couldn't reach his Mac")); try { void p?.stdin.end(); } catch { /* gone */ } p?.kill(); }
	/** Send the one in front. Its time starts now, not while it was waiting behind a slow one. */
	private next() {
		const c = this.#calls[0]; if (!c) return;
		const p = this.#p ??= this.start(); this.#late = setTimeout(() => this.stop(), c.ms);
		try { p.stdin.write(JSON.stringify({ id: ++this.#n, code: c.code }).replace(/[^\0-\x7f]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) + "\n"); void p.stdin.flush(); } catch { this.stop(); }
	}
	/** Runs the body of a function there. One at a time, in order. One that takes too long takes the connection with it. */
	run(code: string, ms: number): Promise<any> {
		if (!MAC) return Promise.reject(new Error("no Mac"));
		return new Promise((ok, no) => { if (this.#calls.push({ code, ms, ok, no }) === 1) this.next(); });
	}
}
/** Looking and doing each have their own, so opening something never waits behind a look at his history. */
export const eyes = new Warm(), hand = new Warm();
/** His own Chrome. Other copies, such as an app's private one, answer to the same name but have their own profile folder. */
export const CHROME = `const now = Date.now(); if (!(now - globalThis.at < 15000)) { globalThis.at = now; globalThis.pids = app.doShellScript('ps -axo pid=,args= | grep "Google Chrome.app/Contents/MacOS/Google Chrome" | grep -v grep | grep -v user-data-dir || true').split(/[\\r\\n]+/).map(l => parseInt(l)).filter(Boolean); }
const pids = globalThis.pids;
`;
