// His own memory, through whatever command he names in RIFF_MEMORY. Read only. The command is run as
//   <command> [-p project] search|recall "<query>" <limit>
// where search is exact and quick, and recall also finds other wordings.
import { existsSync } from "node:fs";
import { ROOT } from "./owner.ts";
import { safe } from "./mac/chat.ts";

const COMMAND = (process.env.RIFF_MEMORY ?? "").split(" ").filter(Boolean);
export const remembers = COMMAND.length > 0;

async function run(args: string[], cwd: string, signal: AbortSignal) {
	const p = Bun.spawn([...COMMAND, ...args], { cwd, stdin: "ignore", stdout: "pipe", stderr: "ignore", signal });
	const out = await new Response(p.stdout).text();
	return await p.exited ? undefined : out.trim();
}
/** Without a project it's looked up from the folder of the thread in front. */
export async function recall(query: string, project: string | undefined, folder: string | undefined, signal: AbortSignal) {
	if (!remembers) throw new Error("No memory is set up here.");
	if (!(query = query.trim()) || query.startsWith("-") || project && !/^\w[\w-]*$/.test(project)) throw new Error("Give the subject in a few words.");
	const stop = AbortSignal.any([signal, AbortSignal.timeout(5000)]), from = [folder, ROOT].filter((f): f is string => !!f && existsSync(f));
	// A folder it doesn't know fails at once, and then it's asked from Riff's own.
	const go = async (how: string) => { for (const cwd of new Set(from)) { const out = await run([...project ? ["-p", project] : [], how, query, "8"], cwd, stop).catch(() => undefined); if (out !== undefined || stop.aborted) return out; } };
	// One at a time, as two together each take as long as both. More than three words are a question, which only recall understands.
	const wanted = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])], exact = wanted.length > 3 ? undefined : await go("search");
	const good = (exact ?? "").split(/\n(?=- )/).filter(r => { const s = r.toLowerCase(), n = wanted.filter(w => s.includes(w)).length; return n >= Math.max(1, Math.floor(.7 * wanted.length)); }).length;
	const more = good >= 2 ? undefined : await go("recall"); signal.throwIfAborted();
	if (exact === undefined && more === undefined) throw new Error("The memory didn't answer, so this says nothing about what's in it.");
	const out = [exact, more].filter(Boolean).join("\n");
	return safe([...new Set(out.split("\n"))].join("\n")).slice(0, 9000);
}
