// The shell and file tools of Riff's own conversation: the same ones, in the same folder and behind the same guard, as a
// T3 thread in ROOT. Anything long belongs in a real T3 thread instead (worker.ts).
import { homedir } from "node:os";
import { resolve } from "node:path";
import { ROOT } from "../owner.ts";
import { findPage, openPage } from "./pages.ts";

const CWD = ROOT;
const LIMIT = 12_000, SECONDS = 60;
type Args = Record<string, any>;
type Check = (event: { toolName: string; toolCallId: string; input: Args }, ctx: { cwd: string }) => Promise<{ block?: boolean; reason?: string } | undefined>;

/** Pi's own guard against mistakes, when this machine has it. Loading it wrongly must not quietly leave the tools open. */
let checking: Promise<Check | undefined> | undefined;
const guard = () => checking ??= (async () => {
	const path = homedir() + "/.pi/agent/extensions/guard.ts";
	if (!await Bun.file(path).exists()) return;
	const hooks: Record<string, any> = {};
	(await import(path)).default({ on: (name: string, f: unknown) => { hooks[name] = f; } });
	await hooks.session_start?.({}, { cwd: CWD });
	if (!hooks.tool_call) throw new Error("Pi's guard has changed, so Riff can't use it");
	return hooks.tool_call as Check;
})();
export const warmHands = () => { void guard().catch(e => console.warn("mac tools:", e.message)); };

const cut = (s: string) => s.length > LIMIT ? s.slice(0, LIMIT / 2) + `\n… ${s.length - LIMIT} characters left out …\n` + s.slice(-LIMIT / 2) : s;
const at = (path: string) => resolve(CWD, String(path).replace(/^~(?=\/|$)/, homedir()));

export async function hand(name: string, args: Args, signal: AbortSignal): Promise<{ out: string; failed?: boolean }> {
	if (name === "find_page") return findPage(String(args.query), signal);
	if (name === "open_page") return openPage(String(args.page), signal, args.frame);
	const input = { ...args }, no = await (await guard())?.({ toolName: name, toolCallId: crypto.randomUUID(), input }, { cwd: CWD });
	signal.throwIfAborted();
	if (no?.block) return { failed: true, out: no.reason ?? "Blocked." };
	if (name === "bash") {
		// Its own process group, so Stop also ends whatever it started.
		const p = Bun.spawn(["setsid", "bash", "-c", String(input.command)], { cwd: CWD, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
		const kill = () => { try { process.kill(-p.pid, "SIGKILL"); } catch { p.kill("SIGKILL"); } };
		let late = false;
		const timer = setTimeout(() => { late = true; kill(); }, SECONDS * 1000);
		signal.addEventListener("abort", kill, { once: true });
		try {
			const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
			signal.throwIfAborted();
			return { failed: late || !!code, out: cut([out, err].filter(Boolean).join("\n").trim()) + (late ? `\nStopped after ${SECONDS} seconds. Use job for long work.` : code ? `\nExit code ${code}` : "") || "Done, no output." };
		} finally { clearTimeout(timer); signal.removeEventListener("abort", kill); }
	}
	const path = at(input.path), file = Bun.file(path);
	if (name === "read") {
		const lines = (await file.text()).split("\n"), from = Math.max(1, +input.offset || 1), n = +input.limit || 400;
		return { out: cut(lines.slice(from - 1, from - 1 + n).join("\n")) + (lines.length > from - 1 + n ? `\n(${lines.length} lines in all)` : "") };
	}
	if (name === "write") { await Bun.write(path, String(input.content)); return { out: "Written." }; }
	if (name === "edit") {
		const was = await file.text(), old = String(input.old), i = was.indexOf(old);
		if (!old || i < 0) return { failed: true, out: "Not found: the old text must match the file exactly." };
		if (was.indexOf(old, i + 1) >= 0) return { failed: true, out: "That text is in the file more than once. Give more of it." };
		signal.throwIfAborted();
		await Bun.write(path, was.slice(0, i) + String(input.new) + was.slice(i + old.length));
		return { out: "Edited." };
	}
	return { failed: true, out: "No such tool." };
}
