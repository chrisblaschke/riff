// His own memory, through whatever command he names in RIFF_MEMORY. Read only. The command is run as
//   <command> [-p project] search|recall "<question>" <limit>
//   <command> [-p project] get <id> ...
// search is quick and comes first, recall also finds other wordings. Both print one record to a line, "- [id] …", cut short, and get prints records whole.
import { existsSync } from "node:fs";
import { ROOT } from "./owner.ts";
import { unless } from "./t3/mcp.ts";
import { safe } from "./mac/chat.ts";

const COMMAND = (process.env.RIFF_MEMORY ?? "").split(" ").filter(Boolean);
export const remembers = COMMAND.length > 0;

async function run(args: string[], cwd: string, signal: AbortSignal) {
	const p = Bun.spawn([...COMMAND, ...args], { cwd, stdin: "ignore", stdout: "pipe", stderr: "ignore", signal });
	// Something it started can hold its output open after it's gone.
	const out = await unless(new Response(p.stdout).text(), signal);
	return await p.exited ? undefined : out.trim();
}
/** Without a project it's looked up from the folder of the thread in front. */
export async function recall(query: string, project: string | undefined, folder: string | undefined, signal: AbortSignal) {
	if (!remembers) throw new Error("No memory is set up here.");
	if (!(query = query.trim()) || query.startsWith("-") || project && !/^\w[\w-]*$/.test(project)) throw new Error("Give the subject in a few words.");
	project = project?.toLowerCase(); // said as a name, kept as a slug
	const stop = AbortSignal.any([signal, AbortSignal.timeout(5000)]), from = [...new Set([folder, ROOT].filter((f): f is string => !!f && existsSync(f)))], which = project ? ["-p", project] : [];
	// A folder it doesn't know fails at once, and then it's asked from Riff's own.
	let cwd = from[0];
	const go = async (how: string) => { for (const f of from) { const out = await run([...which, how, query, "8"], f, stop).catch(() => undefined); if (out !== undefined) cwd = f; if (out !== undefined || stop.aborted) return out; } };
	const wanted = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])], fits = (s = "") => wanted.filter(w => s.toLowerCase().includes(w)).length >= wanted.length / 3;
	const whole = async (list: string) => {
		const lines = list.split(/\n(?=- )/), ids = lines.slice(0, 3).map(l => /^- \[([\w:.-]+)\]/.exec(l)?.[1]).filter(id => id !== undefined);
		const full = ids.length ? await run([...which, "get", ...ids], cwd, stop).catch(() => undefined) : undefined;
		return full ? full.split(/\n(?=## )/).map(r => r.slice(0, 5000)).join("\n") + "\n\nLESS LIKELY, CUT SHORT\n" + lines.slice(ids.length).map(l => l.slice(0, 300)).join("\n") : list;
	};
	const exact = await go("search"); let out = exact && await whole(exact);
	if (!exact || !fits(out)) { const more = await go("recall"); if (exact === undefined && more === undefined) { signal.throwIfAborted(); throw new Error("The memory didn't answer, so this says nothing about what's in it."); } if (more) out = [await whole(more), exact].filter(Boolean).join("\n"); }
	signal.throwIfAborted();
	return safe(out ?? "").slice(0, 14_000);
}
