// His own memory, through whatever command he names in RIFF_MEMORY. Read only. The command is run as
//   <command> [-p project] search|recall "<query>" <limit>
// where search is exact and quick, and recall also finds other wordings.
import { ROOT } from "./owner.ts";
import { safe } from "./mac/chat.ts";

const COMMAND = (process.env.RIFF_MEMORY ?? "").split(" ").filter(Boolean);
export const remembers = COMMAND.length > 0;

async function run(args: string[], cwd: string, signal: AbortSignal) {
	const p = Bun.spawn([...COMMAND, ...args], { cwd, stdin: "ignore", stdout: "pipe", stderr: "ignore", signal });
	const out = await new Response(p.stdout).text();
	return await p.exited ? "" : out.trim();
}
/** Without a project it's looked up from the folder of the thread in front. */
export async function recall(query: string, project: string | undefined, folder: string | undefined, signal: AbortSignal) {
	if (!remembers) throw new Error("No memory is set up here.");
	if (!query.trim() || query.startsWith("-") || project && !/^[\w-]+$/.test(project)) throw new Error("Give the subject in a few words.");
	const cwd = folder && await Bun.file(folder + "/.git/HEAD").exists() ? folder : ROOT, stop = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
	const go = (how: string) => run([...project ? ["-p", project] : [], how, query, "8"], cwd, stop).catch(() => "");
	// Both start at once, so falling back to the slower one costs only its own time.
	const wide = go("recall"), exact = await go("search"), wanted = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])];
	const good = exact.split("\n").filter(l => { const s = l.toLowerCase(); return wanted.filter(w => s.includes(w)).length >= Math.max(2, .6 * wanted.length); }).length;
	const out = good >= 2 ? exact : [exact, await wide].filter(Boolean).join("\n");
	signal.throwIfAborted();
	return safe([...new Set(out.split("\n"))].join("\n")).slice(0, 9000);
}
