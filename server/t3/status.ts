// How a thread stands now, in T3's own words. "Waiting on Final launch review" isn't an answer, so
// this also looks at the helpers doing the work: who each one is, what it was asked and what it last said.
type T3 = { call(name: string, args?: Record<string, unknown>): Promise<any> };
type At = { threadId: string; environmentId?: string };
/** `agent` and `model` as T3 names them. Anything T3 didn't say is left out, never guessed. */
export type Helper = { title?: string; agent?: string; model?: string; status: string; task?: string; said?: string };

const LIVE = ["running", "waiting", "preparing", "starting", "queued"];
const active = (i: any) => /^(?:pending|running|waiting)$/.test(i.status);
/** T3 puts who sent it and the role in front of a task. What it's about comes after. */
const plain = (s: unknown) => String(s ?? "").replace(/^\s*(?:\[T3 Code:[^\]]*\]\s*)+/, "").replace(/^\s*Act as the \S+ sub-agent for this task\.\s*/, "").replace(/\s+/g, " ").trim().slice(0, 600) || undefined;
const standing = (t: any, runs: any[] = []) => String(t.pendingRequestCount ? "waiting for input" : t.status ?? runs[0]?.status ?? "unknown");

/** Every active thread, helpers included. Asked for once, and only when a thread doesn't say which its helpers are. */
export function activeThreads(t3: T3, environmentId?: string) {
	let once: Promise<any[]> | undefined;
	return () => once ??= t3.call("t3_thread_list", { ...environmentId && { environmentId }, allProjects: true, archived: false, includeSubagents: true, statuses: LIVE, limit: 100 }).then(r => r.threads ?? [], () => []);
}

/** `helpers`: how many to look into. He's waiting to hear this, so one that's slow is left at what its parent knows. */
export async function readStatus(t3: T3, at: At, { helpers: most = 3, threads = activeThreads(t3, at.environmentId), patience = 2000 } = {}) {
	const { items, thread, recentRuns = [] } = await t3.call("t3_thread_read", { ...at, view: "activity", limit: 20, runLimit: 1, maxCharsPerItem: 1200 });
	const run = thread.activeRunId ?? thread.latestRunId, current = items.filter((i: any) => !run || i.runId === run);
	const said = current.findLast((i: any) => i.type === "assistant_message" && i.text?.trim())?.text;
	// A long step needn't have a message yet. Never give the brain raw command lines or tool output.
	const step = current.findLast((i: any) => /^(?:command_execution|file_change|file_search|web_search|subagent|tool_call)$/.test(i.type));
	const helpers = most > 0 ? await follow() : [];
	return { title: thread.title, status: standing(thread, recentRuns), said: String(said ?? ""),
		activity: step && { kind: step.type, status: step.status, doing: step.commandDescription, at: step.updatedAt }, ...helpers.length && { helpers } };

	async function follow(): Promise<Helper[]> {
		const soon = <T>(p: Promise<T>) => Promise.race([p.catch(() => undefined), Bun.sleep(patience).then(() => undefined)]);
		// Once its own turn is over, T3 lists what it still waits for. During a turn it doesn't, so find the active threads under it.
		let found: { id?: string; row?: any; item?: any; about?: string }[] = (thread.pendingBackgroundTasks ?? []).filter((t: any) => t.kind === "subagent")
			.map((t: any) => ({ id: t.childThreadId, about: t.description, item: items.findLast((i: any) => i.type === "subagent" && i.subagentId === t.taskId) }));
		const running = current.filter((i: any) => i.type === "subagent" && active(i));
		if (!found.length && thread.activeRunId && (running.length || thread.blockedOnThreadWait)) {
			const under = (await soon(threads()) ?? []).filter((t: any) => t.parentThreadId === at.threadId && t.relationshipToParent !== "fork");
			found = under.map((row: any) => { const same = running.filter((i: any) => i.title && i.title === row.title); return { id: row.threadId, row, item: same.length === 1 ? same[0] : undefined }; });
			if (!found.length) found = running.map((item: any) => ({ item }));
		}
		return Promise.all(found.slice(0, most).map(async ({ id, row, item, about }) => {
			// Messages only: a helper can take a hundred steps after saying what it's doing.
			const read = id ? await soon(t3.call("t3_thread_read", { ...at, threadId: id, view: "messages", limit: 12, runLimit: 1, maxCharsPerItem: 600 })) : undefined;
			const t = read?.thread ?? row, last = read?.recentRuns?.[0], now = t?.activeRunId ?? t?.latestRunId;
			const lines = (read?.items ?? []).filter((i: any) => i.text?.trim() && (!now || i.runId === now)), of = (type: string) => plain(lines.findLast((i: any) => i.type === type)?.text);
			const helper: Helper = { title: plain(t?.title ?? item?.title ?? about)?.slice(0, 120), agent: t?.providerInstanceId, model: last?.executedModel ?? t?.model,
				status: t ? standing(t, read?.recentRuns) : String(item?.status ?? "unknown"), task: of("user_message") ?? plain(item?.text), said: of("assistant_message") };
			return Object.fromEntries(Object.entries(helper).filter(([, v]) => v)) as Helper;
		}));
	}
}
