// The T3 window on his Mac: which thread he has selected, and T3's own list of what can be done there. It asks the desktop app over its
// socket (T3-COMMANDS.md in the T3 fork's app-control work), without focusing it. A T3 that's too old gives undefined, and Riff goes by the screen.
import { quoted, Warm } from "../mac/warm.ts";

export type Spot = { environmentId: string; threadId: string; title: string; project?: string; settled?: boolean; sideChat?: boolean };
export type AppState = { focused: boolean; thread: Spot | null; main: Spot | null; draft?: boolean; path?: string; pane?: string | null; panel?: string | null; selection?: string;
	diff?: { files: { path: string; from?: number; to?: number }[] }; question?: { requestId: string; text: string; options: string[] } };
export type AppCommand = { id: string; source: "key" | "palette" | "slash"; label: string; group?: string; detail?: string; keywords?: string[]; shortcut?: string; enabled: boolean; checked?: boolean;
	effect: "run" | "open" | "send" | "destructive"; takesText?: "optional" | "required" };
/** One of the threads his T3 window has, on whatever machine it's connected to. */
export type AppThread = { environmentId: string; threadId: string; title: string; project?: string; host?: string; owner?: { personId?: string; displayName?: string }; createdAt?: string; updatedAt?: string; status?: string; settled?: boolean; archived?: boolean };
/** lost: T3 may have done it, so it's never tried again. old: this T3 can't be asked. */
export type Ran = { ok: true } | { ok: false; code: string; message: string };
type Reply = { ok: boolean; code?: string; message?: string; [k: string]: any } | undefined;

/** Reads until T3 closes. `nc` hangs up as soon as it has sent, which loses any answer that takes a moment. */
const ASK = `use IO::Socket::UNIX; my ($f) = sort { -M $a <=> -M $b } glob("$ARGV[0]/*.sock"); my $s = $f && IO::Socket::UNIX->new(Peer => $f) or exit; print $s "$ARGV[1]\\n"; $s->flush; print <$s>;`;
const mac = new Warm();
async function overSsh(line: string, ms: number): Promise<Reply> {
	if (process.env.NODE_ENV === "test") return;
	const out = await mac.run(`return app.doShellScript(${JSON.stringify(`/usr/bin/perl -e ${quoted(ASK)} "$(getconf DARWIN_USER_TEMP_DIR)t3code-$(id -u)" ${quoted(line)}`)})`, ms);
	return out ? JSON.parse(out) : undefined;
}
const OLD = "T3 can't be asked for this right now, or needs its next update.";
export class T3App {
	#old = 0;
	constructor(private ask = overSsh) {}
	/** Nothing there, or no answer: for a while the screen has to do, so he never waits for it on every request. */
	async #get(type: string, ms: number, more = {}): Promise<Reply> {
		if (Date.now() < this.#old) return;
		const r = await this.ask(JSON.stringify({ version: 1, requestId: crypto.randomUUID(), type, ...more }), ms).catch(() => undefined);
		if (!r?.ok && type !== "run-command") { this.#old = Date.now() + (r?.code === "invalid-request" ? 60_000 : 30_000); return; } // it may be updated or back any minute
		return r;
	}
	async state(): Promise<AppState | undefined> { try { const r = await this.#get("ui-state", 1500); return r?.ok ? r.state : undefined; } catch { return; } }
	async commands(): Promise<AppCommand[] | undefined> { try { const r = await this.#get("commands", 2500); return r?.ok ? r.commands : undefined; } catch { return; } }
	/** What a T3 that works otherwise is too old to know. The rest of it stays in use. */
	#without = new Map<string, number>();
	async #newer(type: string, ms: number, more: object): Promise<Reply> {
		if (Date.now() < Math.max(this.#old, this.#without.get(type) ?? 0)) return;
		const r = await this.ask(JSON.stringify({ version: 1, requestId: crypto.randomUUID(), type, ...more }), ms).catch(() => undefined);
		if (r?.code === "invalid-request") this.#without.set(type, Date.now() + 60_000);
		return r;
	}
	/** Threads on every machine that window is connected to, also a teammate's that isn't linked to this server. Undefined when it can't say. */
	async threads(ask: { query?: string; person?: string; order?: "created" | "active"; limit?: number }): Promise<AppThread[] | undefined> { const r = await this.#newer("threads", 2000, ask); return r?.ok && Array.isArray(r.threads) ? r.threads : undefined; }
	async openThread(t: { environmentId: string; threadId: string }) { return !!(await this.#newer("open-thread", 4000, { environmentId: t.environmentId, threadId: t.threadId }))?.ok; }
	/** `thread` is the one he meant: when T3 is on another by then, nothing runs. */
	async run(id: string, { text, thread }: { text?: string; thread?: { environmentId: string; threadId: string } } = {}): Promise<Ran> {
		if (!await this.state()) return { ok: false, code: "old", message: OLD };
		try {
			const r = await this.#get("run-command", 15_000, { id, ...text !== undefined && { text }, ...thread && { thread: { environmentId: thread.environmentId, threadId: thread.threadId } } });
			return r?.ok ? { ok: true } : r ? { ok: false, code: r.code ?? "command-failed", message: r.message ?? "T3 couldn't do that." } : { ok: false, code: "lost", message: "T3 didn't answer." };
		} catch { return { ok: false, code: "lost", message: "T3 didn't answer." }; }
	}
}
export const t3app = new T3App();
