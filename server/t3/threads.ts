// The directory is only consulted on a named request. Watch just the runs Riff
// actually addressed, using T3's long poll instead of polling every project.
import { hostname } from "node:os";
import { basename } from "node:path";
import { isHis } from "../owner.ts";
import { T3 } from "./mcp.ts";

// Never let an unnamed thread on another teammate's linked environment
// silently win a spoken-name match. Other owner hosts can be opted in.
export const peers = (process.env.RIFF_T3_PEERS ?? "").split(",").filter(Boolean);
type Environment = { host: string; environmentId?: string };
export type Project = Environment & { projectId: string; project: string; root: string };
export type Thread = Project & { settled?: boolean; title: string; threadId: string; link?: string; /** A side chat he has selected himself. */ side?: boolean; /** Open in front of him and not in the list, like one of his helpers'. */ front?: true; /** The teammate who started it. Riff can open and read it, never write in it. */ by?: string; /** Only his T3 window reaches the machine it's on. */ app?: true };
export type Candidate = Project | Thread;
export type Question = { requestId: string; id: string; question: string; options: { label: string; value?: string }[]; multiSelect?: boolean; allowCustomAnswer?: boolean };
export const env = (t: Environment) => t.environmentId ? { environmentId: t.environmentId } : {};
export const ref = (t: Thread) => ({ ...env(t), threadId: t.threadId });
export const label = (t: Candidate) => ("threadId" in t ? t.title + " · " : "") + t.project + " · " + t.host;

const normal = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const compact = (s: string) => normal(s).replaceAll(" ", "");
// Accept a spoken spelling/spacing slip, but never silently route on it.
function similar(a: string, b: string) {
	if (a.length < 4 || Math.abs(a.length - b.length) > 1) return false;
	let i = 0;
	while (i < a.length && a[i] === b[i]) i++;
	return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
}
function score(name: string, target: string) {
	const n = normal(name), t = normal(target), s = compact(t);
	if (!s) return 0;
	if (compact(n) === s) return 4;
	const words = n.split(" ");
	if ((" " + n + " ").includes(" " + t + " ") || words.includes(s)) return 3;
	if (t.split(" ").every(w => words.includes(w))) return 2;
	return [compact(n), ...n.split(" ")].some(w => similar(s, w)) ? 1 : 0;
}
export function match(all: Candidate[], target: string) {
	let best = 0, choices: Candidate[] = [];
	for (const t of all) {
		const rank = Math.max(score(t.project, target), score(basename(t.root), target),
			...("title" in t ? [score(t.title, target), score(label(t), target)] : []));
		if (!rank || rank < best) continue;
		if (rank > best) { best = rank; choices = []; }
		choices.push(t);
	}
	// Prefer active matches at equal confidence. Always confirm a revival.
	const active = choices.filter(t => !("settled" in t && t.settled));
	return { choices: active.length ? active : choices, confirm: best === 1 || active.length !== 1 };
}

async function pages(t3: T3, name: string, key: string, args: object) {
	const rows = [];
	for (let cursor = 0; rows.length < 300;) {
		const page = await t3.call(name, { ...args, cursor, limit: 100 });
		rows.push(...page[key]);
		if (!(page.nextCursor > cursor)) break;
		cursor = page.nextCursor;
	}
	return rows;
}

export class Directory {
	constructor(readonly t3 = new T3()) {}
	async list(projectsOnly: boolean, target = "") {
		const local = { host: hostname() };
		const links = await this.t3.call("t3_environment_links");
		const hosts: Environment[] = [local, ...links.links.filter((l: any) => l.status === "reachable" && peers.includes(l.label))
			.map((l: any) => ({ host: l.label, environmentId: l.environmentId }))];
		const load = async (host: Environment): Promise<Candidate[]> => {
			const [projects, threads] = await Promise.all([
				pages(this.t3, "t3_project_list", "projects", env(host)),
				projectsOnly ? [] : pages(this.t3, "t3_thread_list", "threads",
					{ ...env(host), allProjects: true, includeSubagents: false, settled: false, archived: false }),
			]);
			const rows: Project[] = projects.filter(p => !p.archivedAt && !p.deletedAt).map(p => ({
				...host, projectId: p.id, project: p.title, root: p.workspaceRoot ?? "",
			}));
			if (projectsOnly) return rows;
			const byId = new Map(rows.map(p => [p.projectId, p]));
			const candidates = (threads: any[]): Thread[] => threads.filter(t => !t.parentThreadId && isHis(t)).map(t => ({
				...host, project: "", root: "", ...byId.get(t.projectId), projectId: t.projectId, title: t.title,
				threadId: t.threadId, link: t.link, settled: t.settled,
			}));
			const open = candidates(threads);
			if (!target || match(open, target).choices.length) return open;
			// Projects often have no unsettled threads. Search only the named
			// project(s) and title, not the entire settled archive.
			const search = (scope: object) => this.t3.call("t3_thread_list", {
				...env(host), ...scope, includeSubagents: false, archived: false, settled: true, limit: 10,
			});
			const hits = await Promise.all([search({ allProjects: true, titleContains: target }),
				...match(rows, target).choices.slice(0, 3).map(p => search({ projectId: p.projectId }))]);
			const older = candidates(hits.flatMap(r => r.threads));
			return [...open, ...new Map(older.map(t => [t.threadId, t])).values()];
		};
		const results = await Promise.all(hosts.map(async host => {
			if (!host.environmentId) return load(host);
			try { return await Promise.race([load(host), Bun.sleep(3000).then(() => [])]); }
			catch { return []; } // an offline peer shouldn't take down local voice control
		}));
		return results.flat();
	}

	async pending(t: Thread): Promise<Question | undefined> {
		const call = (action: string, args = {}) => this.t3.call("t3_pending_request", { ...ref(t), action, ...args });
		const { requestIds } = await call("list"); // T3 excludes permission approvals.
		if (requestIds.length !== 1) return;
		const requestId = requestIds[0], { questions } = await call("read", { requestId });
		if (questions.length !== 1 || questions[0].multiSelect) return;
		return { ...questions[0], requestId };
	}

	async read(t: Thread) {
		const r = await this.t3.call("t3_thread_read", { ...ref(t), limit: 8, runLimit: 1, maxCharsPerItem: 600 });
		// Some providers keep a dynamic tool run "running" even while
		// waiting on a question or permission dialog.
		const status: string = r.thread.pendingRequestCount ? "waiting" : r.thread.status;
		const question = status === "waiting" ? await this.pending(t) : undefined;
		const latest = r.items.filter((x: any) => x.runId === r.thread.latestRunId && x.type === "assistant_message").at(-1);
		const prompt = r.items.filter((x: any) => x.type === "user_message").at(-1);
		const detail: string = question ? question.question + " " + question.options.map((o, i) => (i + 1) + ". " + o.label).join("  ")
			: status === "waiting" ? "Open T3 for approvals or multipart questions."
			: latest?.text || (prompt?.text ? "Task: " + prompt.text.split("\n\nRiff page context")[0] : "");
		return { status, question, runId: r.thread.latestRunId as string, completedAt: r.recentRuns[0]?.completedAt,
			text: status + (detail ? " · " + detail.trim().replace(/\s+/g, " ").slice(0, question ? 700 : 240) : "") };
	}
}
export const directory = new Directory();
