// "Feedback: the caption covers the button", said in any app, goes straight to the thread that looks after that app. Riff's own thread is a
// setting. Every other app's is one he picked, once: by answering which, or with "send feedback on Jam to this thread". Kept by T3's own
// ids, so neither a similar title nor whatever he sent last can catch it. Apps are matched with his T3 projects by name, never by a list.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { called, compact, jobThreads, projectThreads, threadById, threadPlace } from "./places.ts";
import { plain, Which, type Held } from "./where.ts";
import type { Thread } from "../t3/threads.ts";

export type Feedback = { kind: "send" | "what" | "status" | "pin"; /** The app he named. */ app?: string; /** What's left of his words. All of them are sent. */ text: string };
/** `apart`: he only said "feedback", so it may be about Riff and not the app in front. */
export type About = { key: string; name: string; apart?: boolean };
export type Front = { app?: string; url?: string; title?: string; /** The folder of a site Riff is connected to. */ project?: string };

/** Without a pause after it, "feedback" before one of these is a thing he's talking about: a form, or what someone else said. */
const NOUN = /^(?:(?:forms?|pages?|buttons?|tabs?|threads?|loops?|from|is|isn['’]?t|was|wasn['’]?t|were|are|aren['’]?t|has|have|had|says?|said|looks?|sounds?|seems?|emails?|docs?|documents?|surveys?|links?|widgets?|box|boxes|sections?|sessions?|requests?|meetings?|calls?|channels?|tools?|system|process|board|menu|items?|folders?|files?|reports?|notes?|goes|went|should|will|would|to|in|into|and|or|of|at|by|with|given|we|they|he|she)\b|(?:i|you|it)(?:['’]ve| have| just)? (?:got|gave|get|give|received|heard|sent|wrote|left|had)\b)/i;
const LEAD = "(?:(?:some|more|another|here['’]?s|a bit of|piece of) )*";
const ENDS = /\b(?:never ?mind|forget (?:it|that)|(?:scratch|cancel) that)\W*$/i;
const RIFF = /^(?:\W|hey |okay |ok |so |um |uh |and |please |no |actually )*rif[ft]['’]?s? feedback\b/i;
const HOW = /^(?:how(?:['’]?s| is| are|['’]?re)|what(?:['’]?s| is) (?:the (?:status|latest|progress|news) (?:of|on|with)|happening (?:with|to)|going on with)|where(?:['’]?s| is| are)|(?:is there )?any(?:thing new| updates?| news| progress) (?:on|with|about)|(?:the )?status (?:of|on)|check (?:in )?on|did (?:you|they|it|t3|the agent) (?:fix|do|finish|ship|get(?: to)?|see)|is|has|was) (?:(?:all )?(?:my|the|that|our) )?(?:(.+?) )?feedback\b(?: (?:on|for|about) (.+?))?(?: (?:going|coming(?: along)?|doing|done|been|fixed|ready|finished|shipped|live|read|at|yet|so far|now|today|items?|stuff|please))*\W*$/i;
const PIN = [/^(?:send|put|route|point|direct|keep|have)(?: (?:all|any|my|the|future|of|other))* (?:(.+?) )?feedback(?: (?:on|for|about) (.+?))?(?: (?:goes?|going))? (?:to|in|into) (?:this|the (?:current|open|selected))(?: t3)? (?:thread|one|chat|agent)(?: from now on)?\W*$/i,
	/^(?:use|make) this(?: t3)? (?:thread|one|chat) (?:for|the)(?: (?:all|any|my|the))* (?:(.+?) )?feedback(?: thread)?(?: (?:on|for|about) (.+?))?(?: from now on)?\W*$/i];

/** What he means by feedback, by his words alone. Undefined when it's only a word in something else. `known`: an app that has a thread or a project. */
export function feedback(said: string | undefined, known: (name: string) => boolean): Feedback | undefined {
	if (!said || !/\bfeedback\b/i.test(said) || ENDS.test(said)) return;
	const s = plain(said), riff = RIFF.test(said);
	for (const r of PIN) { const m = r.exec(s), app = m?.[1] && known(m[1]) ? m[1] : m?.[2]; if (app && !/^(?:it|this|that|these|those)$/i.test(app)) return { kind: "pin", app: app.replace(/^(?:the|my) | (?:app|site|page|project)$/gi, ""), text: "" }; }
	const how = HOW.exec(s);
	if (how) { const app = (how[1] ?? how[2])?.replace(/^(?:the|my) | (?:app|site|page|project)$/gi, ""); return !app || known(app) ? { kind: "status", ...app && { app }, text: "" } : undefined; }
	let app = riff ? "Riff" : undefined, rest = new RegExp(`^${LEAD}feedback\\b(.*)$`, "is").exec(s)?.[1];
	if (rest === undefined) { // "Jam feedback, the kit list jumps"
		const m = /^(?:the |my )?((?:[^\s,.:;!?]+ ){1,4}?)feedback\b(.*)$/is.exec(s); if (!m || !known(m[1].trim())) return;
		app = m[1].trim(); rest = m[2];
	}
	const paused = /^\s*[^\p{L}\p{N}\s'’"“]/u.test(rest); rest = rest.replace(/^[^\p{L}\p{N}]+/u, "").replace(/^then\b[\s,:]*/i, "");
	if (!paused && NOUN.test(rest)) return;
	const on = app ? undefined : /^(?:on|for|about|regarding)\s+(?:the |my |our )?(.+)$/is.exec(rest)?.[1];
	if (on) {
		const words = on.split(/\s+/); // the longest name he has something by, up to the first pause
		for (let n = Math.min(4, words.length); n && !app; n--) {
			const name = words.slice(0, n).join(" ").replace(/[^\p{L}\p{N}]+$/u, "").replace(/['’]s$/, "");
			if (!/[,.:;!?](?=\s)/.test(name) && known(name)) { app = name; rest = words.slice(n).join(" ").replace(/^(?:app|site|website|page|project)\b/i, ""); }
		}
		// A name nothing goes by. Asking beats sending it to the wrong place.
		const other = app ? undefined : /^(\p{Lu}[\p{L}\p{N}'’&-]*(?: [\p{L}\p{N}'’&-]+){0,3})\s*(?:[:,;.—–-]\s+(.*)|\W*$)/su.exec(on); if (other) { app = other[1]; rest = other[2] ?? ""; }
	}
	return { kind: /[\p{L}\p{N}]/u.test(rest) ? "send" : "what", ...app && { app }, text: rest.trim() };
}

/** What the app or page in front may be called as a project. A page on somebody else's site only counts by its address. */
export function frontNames({ app, url, title, project }: Front) {
	const u = url ? URL.parse(url) : undefined, web = u && /^https?:$/.test(u.protocol), host = web ? u.hostname.replace(/^www\./, "") : "", own = /\.ts\.net$|^localhost$|^[\d.]+$/.test(host);
	return [project?.split("/").filter(Boolean).at(-1), ...web ? own ? (title ?? "").split(/ [|·•—–-] |: /) : host.split(".").slice(0, -1) : [app]].map(s => s?.trim()).filter((s): s is string => !!s);
}

const NOTE = (name: string) => `Feedback on ${name}, from using it. First check whether it's a duplicate of something open or already fixed, and say so if it is. Otherwise triage it, fix it, review and verify the fix, and ship it. Keep other feedback you're still working on going. Report back briefly: what was wrong and whether the fix is live.`;
type Saved = { pins: Record<string, { name: string; thread: Thread }>; /** Apps where plain "feedback" is about Riff, by his own answer. */ riff: string[]; /** What his last feedback was about. */ last?: string };
const at = (t?: Thread) => t && `${t.environmentId ?? ""}/${t.threadId}`;
export class Pins {
	/** He was asked what the feedback is, so what he says next is it. */
	asked?: { at: number; app?: string };
	#memory: Saved = { pins: {}, riff: [] };
	constructor(private path: string | null) {}
	/** Read each time, so it can also be edited by hand. */
	get #saved(): Saved { if (this.path) try { return { pins: {}, riff: [], ...JSON.parse(readFileSync(this.path, "utf8")) }; } catch { /* nothing yet */ } return this.#memory; }
	#save(s: Saved) {
		this.#memory = s; if (!this.path) return;
		mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 }); writeFileSync(this.path + ".new", JSON.stringify(s, null, "\t"), { mode: 0o600 }); renameSync(this.path + ".new", this.path);
	}
	#key(name: string) { const k = compact(name); return k === "rift" && !this.#saved.pins[k] && !projectThreads(name).length ? "riff" : k; }
	/** The thread for one app. RIFF_FEEDBACK_THREAD is Riff's, unless he has since picked another by voice. */
	#thread(key: string): Thread | undefined {
		const pin = this.#saved.pins[key]?.thread; if (pin) return threadById(pin.threadId, pin.environmentId, pin);
		const [id, env] = key === "riff" ? (process.env.RIFF_FEEDBACK_THREAD ?? "").split("/").reverse().map(decodeURIComponent) : [];
		return id ? threadById(id, env) : undefined;
	}
	known = (name: string) => { const k = this.#key(name); return !!k && (k === "riff" || !!this.#saved.pins[k] || projectThreads(name).length > 0); };
	/** `thread` is where the model would send it, for feedback he put some other way. */
	hear(words: string | undefined, thread?: string): Feedback | undefined {
		const f = feedback(words, this.known); if (f || !words) return f;
		if (this.asked && Date.now() - this.asked.at < 30_000 && !ENDS.test(words) && !/^\W*(?:no|nope|nah|nothing|none|cancel|stop|wait)\b[^ ]*\W*$/i.test(words)) return { kind: "send", text: words, app: this.asked.app };
		const m = /^(?:(.+?) )?feedback$/i.exec(thread ?? ""); if (m && (!m[1] || this.known(m[1]))) return { kind: "send", text: words, ...m[1] && { app: m[1] } };
	}
	/** "feedback" or "Jam feedback" as the name of a thread. By itself it's wherever his last feedback went. */
	named(name: string) {
		const m = /^(?:the |my )?(?:(.+?) )?feedback$/i.exec(name.trim()); if (!m) return;
		return m[1] ? this.#thread(this.#key(m[1])) : this.#thread(this.#saved.last ?? "riff") ?? this.#thread("riff");
	}
	/** Which app it's about: the one he named, Riff if he mentions it, or the one in front if that's one of his. Otherwise Riff. */
	about(f: Feedback, front: Front): About {
		const saved = this.#saved, riff = { key: "riff", name: "Riff" };
		if (f.app) { const key = this.#key(f.app); return key === "riff" ? riff : { key, name: saved.pins[key]?.name ?? f.app }; }
		if (/\briff\b/i.test(f.text)) return riff;
		const name = frontNames(front).find(this.known), key = name && this.#key(name);
		return !key || key === "riff" || saved.riff.includes(key) ? riff : { key, name: saved.pins[key]?.name ?? name, apart: true };
	}
	/** Where it goes, or the likeliest threads to ask about, once. Never a new thread. */
	where(f: Feedback, front: Front, words: string): { thread: Thread; held: Held } {
		this.asked = undefined;
		const about = this.about(f, front), held = { words, note: NOTE(about.name), feedback: about }, thread = this.#thread(about.key); if (thread) return { thread, held };
		const own = projectThreads(about.name), near = jobThreads(about.name), riff = about.key === "riff" ? undefined : this.#thread("riff");
		const some = (own.length ? own : near.target ? [near.target] : near.choices).filter(t => at(t) !== at(riff)).slice(0, riff ? 3 : 4), names = called(some.map(threadPlace));
		if (!some.length && !riff) throw new Error(`Nothing sent. No thread is set for feedback on ${about.name}. Tell him to open the right one in T3 and say: send feedback on ${about.name} to this thread.`);
		throw new Which(`Which thread gets feedback on ${about.name}?`, [...some.map((thread, i) => ({ label: names[i], to: { thread } })), ...riff ? [{ label: "Riff’s own", to: { thread: riff } }] : []], held);
	}
	/** What to call where it went. */
	name(a: About, t: Thread) { return a.key !== "riff" && at(t) === at(this.#thread("riff")) ? "Riff" : a.name; }
	/** It got there. What he picked is remembered, unless he gave another app's feedback to Riff just this once. */
	sent(a: About, t: Thread) {
		const s = this.#saved, name = this.name(a, t), toRiff = name === "Riff";
		if (toRiff && a.key !== "riff") { if (a.apart && !s.riff.includes(a.key)) s.riff.push(a.key); }
		else if (!this.#thread(a.key)) s.pins[a.key] = { name: a.name, thread: t };
		s.last = toRiff ? "riff" : a.key; this.#save(s); return name;
	}
	pin(app: string, thread: Thread) {
		const s = this.#saved, key = this.#key(app), name = key === "riff" ? "Riff" : app; if (!key) throw new Error("Ask him which app that is.");
		s.pins[key] = { name, thread }; s.riff = s.riff.filter(k => k !== key); this.#save(s); return name;
	}
}
