// "Feedback: the caption covers the button", said in any app, goes straight to the thread that looks after that app. Riff's own thread is a
// setting. Every other app's is one he picked, once: by answering which, or with "send feedback on Sundial to this thread". Kept by T3's own
// ids, so neither a similar title nor whatever he sent last can catch it. Apps are matched with his T3 projects by name, never by a list.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { called, compact, jobThreads, projectThreads, threadById, threadPlace, titled } from "./places.ts";
import { plain, Which, type Held } from "./where.ts";
import type { Thread } from "../t3/threads.ts";

export type Feedback = { kind: "send" | "what" | "status" | "pin"; /** The app he named. */ app?: string; /** What's left of his words. All of them are sent. */ text: string };
/** `apart`: he only said "feedback", so it may be about Riff and not the app in front. `place`: he hasn't said which it is there yet. */
export type About = { key: string; name: string; apart?: boolean; place?: string };
export type Front = { app?: string; url?: string; title?: string; /** The folder of a site Riff is connected to. */ project?: string };

const ENDS = /\b(?:never ?mind|forget (?:it|that|about it)|(?:scratch|cancel) that|don['’]?t (?:bother|send (?:it|that)|do (?:it|that)))\W*$/i;
const RIFF = /^(?:\W|(?:hey|okay|ok|so|um|uh|and|please|no|actually)\b|rif[ft],)*rif[ft]['’]?s? feedback\b/i;
/** The word, an app before or after it, and then a pause or the end. */
const GIVEN = /^(?:(?:the |my )?([^,.:;!?…—–]+?) )?feedback(?: (?:on|for|about|regarding) (?:the |my )?([^,.:;!?…—–]+?))?(?:\s*(?:[,.:;!?…—–]| -)+\s*(.*))?$/is;
const bare = (app: string) => app.replace(/['’]s$/, "").replace(/^(?:the|my) | (?:app|site|website|page|project)$/gi, "").replace(/['’]s$/, "");
/** Whether the better listen still made it out to be feedback. */
export const still = (said: string) => /^(?:\S+\s+){0,7}\W*feed ?back\b/i.test(said) && !ENDS.test(said);
/** What he said with a comma wherever he paused, by the sound itself: the quick listen leaves most out, and "feedback, form fields jump" isn't "feedback form". */
export function paused(words: { text: string; ms: number }[], pcm: Int16Array, start: number) {
	const F = 160, quiet = (from: number, to: number) => { // the longest silence in there, in ms
		const a = pcm.subarray(Math.max(0, (from - start) * 16), Math.max(0, (to - start) * 16)), loud: number[] = [];
		for (let i = 0; i + F <= a.length; i += F) { let e = 0; for (let j = i; j < i + F; j++) e += a[j] ** 2; loud.push(Math.sqrt(e / F)); }
		const low = Math.max(...loud) / 10; let most = 0, n = 0; for (const v of loud) most = Math.max(most, n = v < low ? n + 1 : 0); return most * 10;
	};
	// Where a word starts is only known to about 0.2 s. A "k" or a "b" closes for up to 150 ms.
	return words.map((w, i) => w.text + (words[i + 1] && i < 12 && !/[^\p{L}\p{N}]$/u.test(w.text) && quiet(w.ms + 150, words[i + 1].ms + 250) >= 180 ? "," : "")).join(" ");
}
const HOW = /^(?:how(?:['’]?s| is| are|['’]?re)|what(?:['’]?s| is) (?:the (?:status|latest|progress|news) (?:of|on|with)|happening (?:with|to)|going on with)|where(?:['’]?s| is| are)|(?:is there )?any(?:thing new| updates?| news| progress) (?:on|with|about)|(?:the )?status (?:of|on)|check (?:in )?on|did (?:you|they|it|t3|the agent) (?:fix|do|finish|ship|get(?: to)?|see)|is|has|was) (?:(?:all )?(?:my|the|our) )?(?:(.+?) )?feedback\b(?: (?:on|for|about) (.+?))?(?: (?:going|coming(?: along)?|doing|done|been|fixed|ready|finished|shipped|live|read|at|yet|so far|now|today|items?|stuff|please))*\W*$/i;
const PIN = [/^(?:send|put|route|point|direct|keep|have)(?: (?:all|any|my|the|future|of|other))* (?:(.+?) )?feedback(?: (?:on|for|about) (.+?))?(?: (?:goes?|going))? (?:to|in|into) (?:this|the (?:current|open|selected))(?: t3)? (?:thread|one|chat|agent)(?: from now on)?\W*$/i,
	/^(?:use|make) this(?: t3)? (?:thread|one|chat) (?:for|the)(?: (?:all|any|my|the))* (?:(.+?) )?feedback(?: thread)?(?: (?:on|for|about) (.+?))?(?: from now on)?\W*$/i];

/** What he means by feedback, by his words alone. Only plain cases: he starts with it and pauses, and an app he names is `known`, so it has a thread
 *  or a project. Anything else, like "feedback on the plan is in Slack", is undefined and the model decides. */
export function feedback(said: string | undefined, known: (name: string) => boolean): Feedback | undefined {
	if (!said || !/\bfeedback\b/i.test(said) || ENDS.test(said)) return;
	const s = plain(said);
	for (const r of PIN) { const m = r.exec(s), app = m?.[1] && known(m[1]) ? m[1] : m?.[2]; if (app && !/^(?:it|this|that|these|those)$/i.test(app)) return { kind: "pin", app: bare(app), text: "" }; }
	const how = HOW.exec(s);
	if (how) { const app = (how[1] ?? how[2]) && bare(how[1] ?? how[2]); return !app || known(app) ? { kind: "status", ...app && { app }, text: "" } : undefined; }
	const riff = RIFF.test(said), m = GIVEN.exec(riff ? said.replace(RIFF, "feedback") : s); if (!m || m[1] && m[2]) return;
	const name = bare(m[1] ?? m[2] ?? ""), app = riff ? "Riff" : /^(?:this|here|it)$/i.test(name) ? "" : name, text = m[3] ?? ""; if (app && !known(app)) return;
	return { kind: /[\p{L}\p{N}]/u.test(text) ? "send" : "what", ...app && { app }, text: text.trim() };
}

/** What the app or page in front may be called as a project, and where that is. It's only a guess, so he's asked about each place once. */
export function guesses({ app, url, title }: Front) {
	const u = url ? URL.parse(url) : undefined, web = u && /^https?:$/.test(u.protocol), host = web ? u.hostname.replace(/^www\./, "") : "", own = /\.ts\.net$|^localhost$|^[\d.]+$/.test(host);
	return { place: web ? u.origin : app ?? "", names: (web ? own ? (title ?? "").split(/ [|·•—–-] |: /) : host.split(".").slice(0, -1) : [app ?? ""]).map(s => s.trim()).filter(Boolean) };
}

const NOTE = (name: string) => `Feedback on ${name}, from using it. First check whether it's a duplicate of something open or already fixed, and say so if it is. Otherwise triage it, fix it, review and verify the fix, and ship it. Keep other feedback you're still working on going. Report back briefly: what was wrong and whether the fix is live.`;
type Saved = { pins: Record<string, { name: string; thread: Thread }>; /** Whether "feedback" in this place is about the app that seems to be there, or about Riff: his own answer, by place and app. */ places: Record<string, string>; /** What his last feedback was about. */ last?: string };
const at = (t?: Thread) => t && `${t.environmentId ?? ""}/${t.threadId}`;
export class Pins {
	#memory: Saved = { pins: {}, places: {} };
	constructor(private path: string | null) {}
	/** Read each time, so it can also be edited by hand. */
	get #saved(): Saved { if (this.path) try { return { pins: {}, places: {}, ...JSON.parse(readFileSync(this.path, "utf8")) }; } catch { /* nothing yet */ } return this.#memory; }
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
		const m = /^(?:the |my )?(?:(.+?) )?feedback$/i.exec(thread ?? ""); if (m && (!m[1] || this.known(m[1]) || !titled(thread!).length)) return { kind: "send", text: words, ...m[1] && { app: m[1] } };
	}
	/** "feedback" or "Sundial feedback" as the name of a thread. By itself it's wherever his last feedback went. */
	named(name: string) {
		const m = /^(?:the |my )?(?:(.+?) )?feedback$/i.exec(name.trim()); if (!m) return;
		return m[1] ? this.#thread(this.#key(bare(m[1]))) : this.#thread(this.#saved.last ?? "riff") ?? this.#thread("riff");
	}
	/** Which app it's about: the one he named, Riff if he mentions it, or the one in front if that's one of his. Otherwise Riff. */
	about(f: Feedback, front: Front): About {
		const saved = this.#saved, riff = { key: "riff", name: "Riff" };
		if (f.app) { const key = this.#key(f.app); return key === "riff" ? riff : { key, name: saved.pins[key]?.name ?? f.app }; }
		if (/\briff\b/i.test(f.text)) return riff;
		// A site Riff is connected to has its folder, which is no guess.
		const folder = front.project?.split("/").filter(Boolean).at(-1), sure = !!folder && this.known(folder), at = sure ? { place: "project", names: [folder] } : guesses(front);
		const name = at.names.find(this.known), key = name && this.#key(name); if (!key || key === "riff") return riff;
		const place = `${at.place} ${key}`, told = saved.places[place]; if (told === "riff") return riff;
		return { key, name: saved.pins[key]?.name ?? name, apart: true, ...!told && !(sure && saved.pins[key]) && { place } };
	}
	/** Where it goes, or the likeliest threads to ask about, once. Never a new thread. */
	where(f: Feedback, front: Front, words: string): { thread: Thread; held: Held } {
		const about = this.about(f, front), held = { words, feedback: about }, thread = this.#thread(about.key); if (thread && !about.place) return { thread, held };
		const own = projectThreads(about.name), near = jobThreads(about.name), riff = about.key === "riff" ? undefined : this.#thread("riff");
		const some = (thread ? [thread] : own.length ? own : near.target ? [near.target] : near.choices).filter(t => at(t) !== at(riff)).slice(0, riff ? 3 : 4), names = called(some.map(threadPlace));
		const offer = riff && (about.apart || some.length); if (!some.length && !offer) throw new Error(`Nothing sent. No thread is set for feedback on ${about.name}. Tell him to open the right one in T3 and say: send feedback on ${about.name} to this thread.`);
		throw new Which(`Which thread gets feedback on ${about.name}?`, [...some.map((thread, i) => ({ label: names[i], to: { thread } })), ...offer ? [{ label: "Riff’s own", to: { thread: riff } }] : []], held);
	}
	/** What to call where it went. */
	name(a: About, t: Thread) { return a.key !== "riff" && at(t) === at(this.#thread("riff")) ? "Riff" : a.name; }
	/** What goes with his words, for whoever got it. */
	note(a: About, t: Thread) { return NOTE(this.name(a, t)); }
	/** It got there. What he picked is remembered, unless he gave another app's feedback to Riff just this once. */
	sent(a: About, t: Thread) {
		const s = this.#saved, name = this.name(a, t), toRiff = name === "Riff";
		if (a.place) s.places[a.place] = toRiff ? "riff" : a.key;
		if (!(toRiff && a.key !== "riff") && !this.#thread(a.key)) s.pins[a.key] = { name: a.name, thread: t };
		s.last = toRiff ? "riff" : a.key; this.#save(s); return name;
	}
	pin(app: string, thread: Thread) {
		const s = this.#saved, key = this.#key(app), name = key === "riff" ? "Riff" : app; if (!key) throw new Error("Ask him which app that is.");
		s.pins[key] = { name, thread }; for (const p in s.places) if (p.endsWith(" " + key)) delete s.places[p]; this.#save(s); return name;
	}
}
