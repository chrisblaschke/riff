// The conversation as he reads it: in the panel under Riff's bar, and on the /chat page. Everything comes from the brain's own turns
// and its private file, so what he sees is what Riff works from, put in plain words. Nothing here is ever sent to a model.
import type { Brain, Turn } from "./brain.ts";

// T3's hosted links escape both IDs; the Mac encodes raw IDs for its own URL.
// Older receipts already had a v2 prefix but kept the hosted worker's escapes.
export function threadLink(link?: string) {
	const url = link?.replace(/^\[.*\]\(([^)]+)\)$/, "$1");
	const hosted = /^https:\/\/app\.t3\.codes\/threads\/([^/]+)\/([^/?#]+)$/.exec(url ?? "");
	if (!hosted) return url?.replace(/^(t3-thread:\/\/v2\/[^/]+\/)mcp%3Alaunch%3A([a-z0-9._-]+)$/i, "$1mcp:launch:$2");
	try {
		const ids = hosted.slice(1).map(id => decodeURIComponent(id));
		if (ids.every(id => /^[a-z0-9][a-z0-9._:%-]*$/i.test(id))) return "t3-thread://v2/" + ids.join("/");
	} catch { /* A malformed link mustn't break chat history. */ }
}
const FAILED = /wrong|can[’']t|couldn[’']t|didn[’']t|wasn[’']t|isn[’']t|doesn[’']t|failed|problem|limit/i;

export type Part = { kind: "say" | "ask" | "did" | "news" | "note"; text: string; /** All there is to know about it, for when he opens it. */ detail?: string; options?: string[]; link?: string; failed?: true; /** Still going on. */ now?: true };
export type Entry = { id: string; at: number; you?: string; typed?: true; /** Riff wasn't sure this was him, or it wasn't. */ unsure?: true; /** What was in front of him, and looked at. */ saw?: string; parts: Part[]; /** He started afresh here. */ fresh?: true };

/** Commands and files can hold keys. He can always look at the source; a chat that floats over his screen isn't the place. */
export const safe = (s: string) => s
	.replace(/-----BEGIN [^-]*PRIVATE KEY-----[^]*?(?:-----END [^-]*-----|$)/g, "(private key hidden)")
	.replace(/\b(?:sk|pk|rk|ghp|gho|ghu|ghs|github_pat|glpat|xox[abeoprs]|AKIA|ASIA|AIza|ya29|tskey|hf|npm)[-_.]?[\w.-]{16,}|\beyJ[\w-]{8,}\.[\w-]{8,}(?:\.[\w-]*)?/g, "(hidden)")
	.replace(/\b((?:Bearer|Basic)\s+)[\w.+/=~-]{12,}/gi, "$1(hidden)")
	.replace(/(\b[\w-]*(?:passw(?:or)?d|passcode|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)[\w-]*["']?\s*[:=]\s*["']?)(?!["'\s(])[^\s"',;]{4,}/gi, "$1(hidden)")
	.replace(/(\w+:\/\/[^\s/:@]+:)[^\s/@]+@/g, "$1(hidden)@")
	.replace(/(?:data:[\w/+.-]+;base64,)?[A-Za-z0-9+/]{300,}={0,2}/g, "(data)");

const cut = (s: string, n = 70) => { s = s.replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n).replace(/\s+\S*$/, "") + "…" : s; };
const json = (s: unknown) => { try { return JSON.parse(String(s)); } catch { return undefined; } };
/** Each act, once it's done and while it's going on. */
const ACTS: Record<string, [string, string]> = { click: ["Clicked", "Clicking"], press: ["Pressed", "Pressing"], double: ["Double-clicked", "Double-clicking"], right: ["Right-clicked", "Right-clicking"], hover: ["Pointed at", "Pointing at"], drag: ["Dragged", "Dragging"],
	scroll: ["Scrolled", "Scrolling"], type: ["Typed", "Typing"], keys: ["Pressed", "Pressing"], menu: ["Chose", "Choosing"], open: ["Opened", "Opening"], switch: ["Switched to", "Switching to"] };
const TOOLS: Record<string, [string, string]> = { page: ["Changed the page", "Changing the page"], undo_page: ["Undid a page change", "Undoing a page change"], look: ["Looked at the screen", "Looking at the screen"], draw: ["Drew on the screen", "Drawing on the screen"], bar: ["Moved the bar", "Moving the bar"],
	bash: ["Ran a command", "Running a command"], read: ["Read", "Reading"], edit: ["Edited", "Editing"], write: ["Wrote", "Writing"], find_page: ["Looked for", "Looking for"], open_page: ["Opened a page", "Opening a page"],
	job_status: ["Checked T3", "Checking T3"], history: ["Searched T3", "Searching T3"], threads: ["Looked through T3's threads", "Looking through T3's threads"], memory: ["Checked memory", "Checking memory"], job: ["Gave it to T3", "Giving it to T3"], stop_job: ["Stopped the T3 job", "Stopping the T3 job"], answer_job: ["Answered T3", "Answering T3"] };
const bad = /^(?:A step |Not |Failed|Several apps|No (?:app|such)|It may or may not|He (?:stopped|interrupted)|Could|T3 (?:may|isn)|Nothing was|This website isn|The page (?:reload|isn)|A different page|His T3 job hadn)/;

/** `button "Save"` is Save, and one without a name is at least a button. */
const called = (was: string) => /"(.+?)"/.exec(was)?.[1] ?? was.replace(/^(\w+).*/s, (_, kind) => `a ${kind.replace(/[A-Z]/g, (c: string) => " " + c.toLowerCase())}`);
/** One step in words. `names` has what the controls were called, as their ids mean nothing later. */
function step(s: any, names: Map<string, string>, tense: 0 | 1): string {
	const named = (on: any) => typeof on === "string" ? names.get(on) : on?.find, name = (on: any) => named(on) ?? s.what;
	const secret = /passw|passcode|secret|\bpin\b/i.test(name(s.on) ?? "");
	const what = s.act === "type" ? (secret ? "a password" : `“${s.text ?? ""}”`) : s.act === "keys" ? s.keys : s.act === "menu" ? (Array.isArray(s.path) ? s.path.join(" › ") : "") : s.act === "open" || s.act === "switch" ? s.app
		: s.act === "scroll" ? (!Array.isArray(s.by) ? "" : s.by[1] ? (s.by[1] > 0 ? "down" : "up") : s.by[0] > 0 ? "right" : "left") : s.act === "drag" ? [named(s.from) ?? s.what, named(s.to) && `to ${named(s.to)}`].filter(Boolean).join(" ") : name(s.on);
	return [ACTS[s.act]?.[tense] ?? s.act, what || (s.act === "scroll" ? "" : "something")].filter(Boolean).join(" ");
}
function did(name: string, args: any, out: string | undefined): Part {
	const failed = out !== undefined && bad.test(out), tense = out === undefined || failed ? 1 : 0;
	let text = (TOOLS[name] ?? [name.replaceAll("_", " "), name.replaceAll("_", " ")])[tense], detail = [args && Object.keys(args).some(k => k !== "last") ? JSON.stringify({ ...args, last: undefined }, null, 1) : "", out].filter(Boolean).join("\n\n");
	if (name === "mac") {
		const names = new Map<string, string>(), raw = out ?? "", unquote = (s: string) => json(`"${s}"`) ?? s;
		for (const [, id, was] of raw.matchAll(/"on":"(k\d+)"[^{}]*?"expect":"((?:[^"\\]|\\.)*)"/g)) names.set(id, called(unquote(was)));
		const steps: any[] = Array.isArray(args?.steps) ? args.steps : [], log: any[] = json(/\[\{"step".*\]$/s.exec(raw)?.[0]) ?? [], whys = [...new Set([...raw.matchAll(/"why":"((?:[^"\\]|\\.)*)"/g)].map(m => unquote(m[1])))];
		const words = steps.map(s => step(s, names, tense)); text = cut(words.map((w, i) => i ? w[0].toLowerCase() + w.slice(1) : cut(w)).join(", "), 90) || (tense ? "Using the Mac" : "Used the Mac");
		const changed = log.flatMap(l => l.changed ?? []).map(String);
		detail = [steps.map((s, i) => `${steps.length > 1 ? `${i + 1}. ` : ""}${step(s, names, 0)}${log[i]?.status ? ` (${log[i].status})` : ""}`).join("\n"), raw.replace(/\s*\[\{"step"[^]*$/, ""), whys.join("\n"), changed.length ? "What changed on the screen:\n" + changed.join("\n") : ""].filter(Boolean).join("\n\n");
	} else if (name === "bash") { if (args?.doing) text = tense ? args.doing : `${text}: ${args.doing[0].toLowerCase()}${args.doing.slice(1)}`; detail = `$ ${args?.command ?? ""}\n\n${out ?? ""}`.trim(); }
	else if (/^(?:read|edit|write)$/.test(name)) { text += " " + String(args?.path ?? "a file").split("/").at(-1); detail = [args?.path, name === "edit" ? `- ${args?.old}\n+ ${args?.new}` : args?.content, out].filter(Boolean).join("\n\n"); }
	else if (name === "page") { const what = /^Changed: ([^\n]+)/.exec(out ?? "")?.[1]; if (what) text += ": " + cut(what.replace(/@\d+\s*(?:code to )?/g, "")); detail = [args?.ops, out].filter(Boolean).join("\n\n"); }
	else if (name === "find_page") { text += ` “${cut(String(args?.query ?? "").split("|")[0], 50)}”`; detail = [args?.query, out].filter(Boolean).join("\n\n"); }
	else if (name === "open_page" && !failed && out) text = cut(out);
	else if (name === "job") detail = [args?.note && `Riff's note: ${args.note}`, out].filter(Boolean).join("\n\n");
	if (failed) text += /^He /.test(out!) ? ": stopped" : " didn’t work";
	return { kind: "did", text: safe(text), ...(detail && { detail: safe(detail) }), ...(failed && { failed: true as const }), ...(out === undefined && { now: true as const }) };
}
const words = (x: any) => (Array.isArray(x.content) ? x.content : []).map((c: any) => c.text ?? "").join("").trim();

/** One turn, in the order it happened. */
export function entry(t: Turn): Entry {
	const parts: Part[] = [], items = t.items ?? [], outs = new Map<string, string>(items.flatMap(x => x.type === "function_call_output" ? [[x.call_id, String(x.output)] as const] : [])), said = t.typed ?? t.heard;
	for (const x of items) {
		if (x.type === "function_call") {
			const args = json(x.arguments);
			if (x.name === "wait" || x.name === "ignore") continue;
			if (x.name === "ask") parts.push({ kind: "ask", text: safe(String(args?.question ?? "")), options: Array.isArray(args?.options) ? args.options.map((o: unknown) => safe(String(o))) : [] });
			else if (!/^(?:Not done yet: what he really said|Not done, because the step before it|The rest of these steps|The page just loaded, so nothing)/.test(outs.get(x.call_id) ?? "")) parts.push(did(x.name, args, outs.get(x.call_id))); // never started, so nothing went wrong
		}
		if (x.type !== "message" || x.role !== "assistant") continue;
		const text = words(x), news = t.news ?? (/^\(From his T3 [^,]*, (\w+): ([^]*)\)$/.exec(text)?.slice(1) as [string, string] | undefined), once = /^\(Did it at once: (.*)\)$/s.exec(text);
		if (once) { const s = json(once[1]); parts.push({ kind: "did", text: safe(s ? step(s, new Map(typeof s.on === "string" && s.expect ? [[s.on, called(s.expect)]] : []), 0) : "Did it") }); }
		else if (Array.isArray(news)) parts.push({ kind: "news", text: safe(news[1]), ...(news[0] === "problem" && { failed: true as const }) });
		else if (news) parts.push({ kind: "news", text: safe(news.full || news.text), ...(news.link && { link: threadLink(news.link) }), ...(news.options?.length && { options: news.options }), ...(news.kind === "problem" && { failed: true as const }) });
		else if (text) parts.push({ kind: "say", text: safe(text) });
	}
	if (t.note) parts.push({ kind: "note", text: safe(t.note), ...(t.link && { link: threadLink(t.link) }), ...(FAILED.test(t.note) && { failed: true as const }) });
	return { id: t.id ?? `at${t.at}`, at: t.at, ...(said && { you: safe(said) }), ...(t.typed && { typed: true as const }), ...((t.theirs || t.his === false) && { unsure: true as const }), ...(t.about && { saw: t.about }), parts, ...(t.fresh && { fresh: true as const }) };
}
const shows = (e: Entry) => !!e.you || !!e.parts.length || !!e.fresh;
/** All of it, oldest first, with what's going on right now at the end. */
export function history(brain: Brain): Entry[] {
	const all = brain.log(), saved = new Set(all.map(t => t.id));
	return [...all, ...brain.turns.filter(t => !saved.has(t.id))].map(entry).filter(shows).sort((a, b) => a.at - b.at); // a turn is only kept once it's over
}

const PAGE = 40;
/** Keeps the panel up to date while it's open. It's fed by the frames that go to the bar anyway, and also keeps a line of what Riff only
 *  showed there, such as a failure, which isn't part of what it remembers. */
export class Chat {
	#open = false; #timer?: Timer; #saved = new Set<string>(); #live = new Map<string, string>(); #last = "";
	#you = ""; /** The same words after the bar has cleared them, until a turn has them. */ #said = ""; #typed = false; #doing = ""; #working = false; #noted = { text: "", at: 0 };
	readonly #onSaved = (t: Turn) => { if (!this.#you || (t.typed ?? t.heard) === this.#said) this.#said = ""; this.#saved.add(t.id!); this.#live.delete(t.id!); const e = entry(t); if (this.#open && shows(e)) this.send({ type: "chat", turns: [e], ...this.#rest() }); };
	constructor(private brain: Brain, private send: (frame: object) => void) { brain.saved = this.#onSaved; for (const t of brain.turns) this.#saved.add(t.id!); }
	/** `open`, `before` an entry he has scrolled up to, or `fresh`. */
	asked(m: any) {
		if (m.fresh === true) return this.brain.fresh(); // which is saved, and so told like anything else
		if (m.open === false) return this.close(false);
		const all = history(this.brain), end = typeof m.before === "string" ? all.findIndex(e => e.id === m.before) : all.length;
		if (end < 0) return;
		const turns = all.slice(Math.max(0, end - PAGE), end), older = typeof m.before === "string";
		if (!older) {
			this.#open = true; this.#saved = new Set(this.brain.log().map(t => t.id!)); this.#live.clear();
			clearInterval(this.#timer); this.#timer = setInterval(() => this.#tick(), 100);
		}
		this.send({ type: "chat", turns, [older ? "older" : "all"]: true, more: end > PAGE, ...this.#rest() });
	}
	close(gone = true) { this.#open = false; clearInterval(this.#timer); if (gone && this.brain.saved === this.#onSaved) this.brain.saved = undefined; }

	/** Where what Riff remembers begins, and what's being said and done but isn't a turn yet. */
	#rest() {
		const { turns, draft } = this.brain, going = turns.findLast(t => !this.#saved.has(t.id!)), said = going ? entry(going).parts : [];
		const now = { ...(!going && this.#you && { you: safe(this.#you) }), ...(this.#working && draft.trim() && !said.some(p => p.text.startsWith(safe(draft.trim()))) && { riff: safe(draft.trim()) }), ...(this.#working && !said.some(p => p.now) && { doing: this.#doing || "Working…" }) };
		return { remembers: turns[0]?.at ?? null, now };
	}
	#tick() {
		const turns = this.brain.turns.filter(t => !this.#saved.has(t.id!)).map(entry).filter(shows).filter(e => { const s = JSON.stringify(e), same = this.#live.get(e.id) === s; this.#live.set(e.id, s); return !same; });
		// It turned out not to be him, so it's as if it was never said.
		const gone = [...this.#live.keys()].filter(id => !this.brain.turns.some(t => t.id === id)); for (const id of gone) this.#live.delete(id);
		const rest = this.#rest(), s = JSON.stringify(rest);
		if (!turns.length && !gone.length && s === this.#last) return;
		this.#last = s; this.send({ type: "chat", turns, ...(gone.length && { gone }), ...rest });
	}

	/** Every frame on its way to the bar. */
	saw(m: any) {
		if (m.type === "state") {
			this.#working = m.state === "working"; this.#doing = m.doing ?? "";
			if (!this.#working) this.brain.draft = "";
			if (m.state !== "working") this.#typed = false;
			if (m.state === "idle") { this.#you = ""; const was = this.#said; setTimeout(() => { if (this.#said === was) this.#said = ""; }, 1500).unref(); } // a failure is told right after
		}
		if (m.type !== "caption") return;
		if (m.from === "you") { this.#you = m.text; if (m.text) this.#said = m.text; }
		else if (m.text && !m.passing) this.#note(m.text, m.link);
	}
	/** What comes next, he typed. */
	typing() { this.#typed = true; }
	#note(text: string, link?: string) {
		if (text === "On it." || this.#doing && text === this.#doing.replace(/…?$/, ".")) return; // what it did says so
		const near = this.brain.turns.slice(-3), lately = near.flatMap(t => t.items.map(words)), plain = (s: string) => s.replace(/\s+/g, " ");
		if (near.some(t => t.news && text.startsWith(t.news.text)) || lately.some(s => s && (plain(s).includes(plain(text)) || plain(text).startsWith(plain(s))))) return;
		// Only a failure of his own request takes his words along.
		const lost = !!this.#said && FAILED.test(text) && !/sound like you/.test(text);
		if (this.#noted.text === text && Date.now() - this.#noted.at < 10 * 60_000 && !lost) return;
		this.#noted = { text, at: Date.now() };
		// What he said goes with it when nothing else has kept that.
		const said = lost && !this.brain.turns.some(t => !this.#saved.has(t.id!)) && !near.some(t => Date.now() - t.at < 10 * 60_000 && (t.typed ?? t.heard) === this.#said) ? { [this.#typed ? "typed" : "heard"]: this.#said } : {};
		if (lost) this.#you = this.#said = "";
		this.brain.jot({ note: text, ...said, ...(link && { link }) });
	}
}
