// Where his words send something: his own words decide, never a guess. And a record of every send, so "where did that go?",
// "open it" and "take that back" are answered from what really happened.
import type { Thread } from "../t3/threads.ts";

const POLITE = /^(?:(?:hey|okay|ok|so|um|uh|and|riff|please|now|then|no|nope|sorry|wait|actually|yeah|yes|(?:can|could|would|will) you|i(?:['’]d| would) like you to|i (?:want|need) you to|go ahead and|let['’]?s)[, ]+)*/i;
export const plain = (s: string) => s.replace(/\bt[ -]?three\b/gi, "T3").replace(/\s+/g, " ").trim().replace(POLITE, "");
/** "The correct thread" is no thread's name, however many titles have "correct" in them. */
const vague = (name: string) => /^(?:(?:the|a|an|very|most|correct|proper|appropriate|relevant|existing|right|wrong|best|usual|actual|respective|corresponding|suitable|same|other|specific|particular)\b ?)+$/i.test(name.trim());
/** Words that point back at what he said before, and are nothing to send by themselves. */
const BACK = /^(?:it|this|that|them|these|those|the same(?: thing)?|the question|my question)?[.!?]*$/i;
const SIDE = /\bside[- ]?(?:chat|thread|conversation)\b/i, TOLD = /^(?:tell|ask|message|have|get) (?:the |my )?(?!(?:an?|another|one|some|brand[- ]new|new|fresh|separate|side|it|them)\b|(?:this|that|same|current)\b(?! (?:T3 )?(?:thread|agent)\b))[^.?!,]{1,60}? (?:thread|agent) (?:to|that|about|if|whether)\b/i;
const NEW = /(?:\b(?:start|open|create|make|spin up|spawn|kick off|launch|begin|put|send|do|move|use|give|pass|take|run|ask|tell|message|have|try|get|fire up|set up|want|need|in|into|to)\b[^.?!]{0,60}? |^)(?:a |an |another |one |some )?(?:brand[- ]new|new|fresh|separate) (?:T3 )?((?:(?!thread\b|agent\b|session\b)[\p{L}\p{N}'’.&-]+ ){0,4})(?:thread|agent|session)\b/iu;
/** "Start a thread": one that isn't there yet, without saying new. "Open a thread" could be either. */
const START = /\b(?:start|create|make|spin up|spawn|kick off|launch|begin) (?:a|an|another) ((?:(?!thread\b|agent\b|session\b|side\b)[\p{L}\p{N}'’.&-]+ ){0,4})(?:thread|agent|session)\b/iu;
const HERE = /\b(?:in|into|to|tell|ask|message|use|with|on) (?:this|the (?:current|open|selected|active)) (?:T3 )?(?:thread|agent|session|chat|conversation)\b|\bthe (?:T3 )?(?:thread|agent|chat) (?:that )?(?:i['’]?(?:ve| have)|i|that['’]?s|is|we['’]?re)\b[^.?!]{0,16}? (?:open|selected|on|in|looking at|up|viewing)\b/i;

export type Meant = { to: "here" | "that" | "main" | "other" } | { to: "new"; /** The project or group he named. */ in?: string; /** "In that group": which one was said before. */ vague?: boolean; /** "A new Riff thread": maybe a project, maybe just what it's about. */ loose?: boolean } | { to: "side"; ask?: string; /** "Ask that": what he means was said before. */ back?: boolean; /** The thread to open it on, when it isn't the one he has selected. */ on?: string } | { to: "named"; name: string };
/** Which thread his own words say. Undefined when they don't: then the caller's best reading may stand. */
export function meant(said?: string): Meant | undefined {
	if (!said) return;
	// "Not this thread, the menu thread": what he ruled out isn't where it goes.
	const s = plain(said).replace(/\b(?:not|isn['’]?t|rather than|instead of) (?:(?:in|into|to|for) )?(?:this|that|the(?: [\p{L}\p{N}'’-]+){0,4}|a new|an?)(?: T3)? (?:thread|agent|one)\b[, ]*(?:but |it['’]?s )?/giu, "")
		.replace(/\b(?:don['’]?t|do not|never|without)\b[^,.;!?]{0,50}?\bthread\b[,;.]?\s*(?:(?:and|but|just)\b\s*)*/gi, "").replace(POLITE, "");
	const bare = /^(?:(?:in|to|into) )?((?:the|my|this|that|an?) [^,.;!?]{0,60}thread)[.!?]*$/i.exec(s)?.[1]; if (bare) return meant(`put it in ${bare}, please`);
	const told = TOLD.test(s);
	if (!told && /\b(?:start|open|create|make|use|put|do|try|ask|spin up|launch|have|run|want|need|begin|in|into|to)\b[^.?!]{0,60}\bside[- ]?(?:chat|thread|conversation)\b/i.test(s) && !/\b(?:don['’]?t|do not|without|no need)\b[^.?!]{0,30}\bside/i.test(s)) {
		const rest = s.slice(s.search(SIDE)).replace(SIDE, ""), on = /^ (?:to|on|off|for|in|with|from|of) (?:the |my )(?!(?:current|open|selected|main) )([^,.?!]{1,60}?) (?:thread|agent)\b/i.exec(rest);
		const after = rest.slice(on?.[0].length ?? 0).replace(/^\s*(?:(?:to|on|off|for|in|with|from|here|of)\b\s*)?(?:(?:this|that|it|here)\b\s*)?(?:(?:one|thread|agent|chat)\b\s*)?[,.:]?\s*/i, "");
		const ask = /^(?:(?:and|then|to|please)\s+)*(?:ask(?:ing)?|say(?:ing)?|tell(?:ing)?)\b(?: (?:it|them|him|her|the agent|claude)(?= \S))?(?: (?:to|that)(?= \S))?[,:]?\s*(.*)$/i.exec(after)?.[1]
			?? /^(?:ask|say)\b (.+?),? (?:in|on|with) (?:a|the|another) (?:new )?side/i.exec(s)?.[1] ?? /^(?:about|for) (.+)$/i.exec(after)?.[1];
		return { to: "side", ...on && { on: on[1] }, ...ask !== undefined && (BACK.test(ask) ? { back: true } : { ask }) };
	}
	// What comes just before "new" or "start a" can turn it round: "the new thread" is there already.
	const fresh = told ? undefined : [NEW, START].map(r => r.exec(s)).find(m => {
		const at = m ? m[0].search(/\b(?:brand[- ]new|new|fresh|separate) (?:T3 )?(?=\S)/i) : -1;
		return m && !/\b(?:don['’]?t|do not|not|never|without|the|this|that|my|your)\s*$/i.test(s.slice(0, m.index + Math.max(at, 0))) && !/\b(?:don['’]?t|do not|never)\b/i.test(m[0]);
	});
	if (fresh) {
		const rest = s.slice(fresh.index + fresh[0].length), named = /^,? (?:in|inside|under|within|for|on) (?:the |my |our )?([\p{L}\p{N}][\p{L}\p{N} .'’&_-]*?)(?: (?:group|project|folder|repo)\b|(?=[,.!?:;]|$| (?:and|to|that|about|for|where|which|with|asking|saying|so|called|named|telling)\b))/iu.exec(rest)?.[1];
		const kind = fresh[1].trim() || undefined, some = !!named && /^(?:project|group|folder|repo|one|(?:right|correct)(?: (?:one|project|group))?)$/i.test(named), into = named && !some && !/^(?:this|that|it|there|here|same|me)\b/i.test(named) ? named : kind;
		return { to: "new", ...into && { in: into }, ...into && into === kind && { loose: true }, ...named && !into && (some || /^that\b/i.test(named)) && { vague: true } };
	}
	const direct = directJob(said) ?? directJob(s);
	if (direct === "other" || direct === "here" || direct === "that") return { to: direct };
	if (direct && !/^(?:main|current|selected|open|active)$/i.test(direct)) return { to: "named", name: direct };
	if (/\b(?:to|in|into|tell|ask|message) the main (?:T3 )?(?:thread|chat|conversation|one|agent)\b/i.test(s)) return { to: "main" };
	if (HERE.test(s) || /^(?:current|selected|open|active)$/i.test(direct ?? "")) return { to: "here" };
	if (/\b(?:to|in|into|tell|ask|message) (?:that|the same) (?:T3 )?(?:thread|agent)\b/i.test(s)) return { to: "that" };
	const names = [...s.matchAll(/\b(?:to|in|into|tell|ask|message|use) (?:the |my )([\p{L}\p{N}][\p{L}\p{N} .'’_-]{0,60}?) (?:T3 )?thread\b/giu)].map(m => m[1]).filter(n => !vague(n) && !/\b(?:and|or|new|other|main|right|wrong|to|thread)\b/i.test(n));
	return new Set(names).size === 1 ? { to: "named", name: names[0] } : undefined;
}

/** "Send it to the Sundial thread", with nothing else to pass on: just the name, to match with what he was asked to choose from. */
export function onlyWhere(said: string) {
	const m = /^((?:send|put|move|give|pass) (?:it|that|this)(?: message)? (?:over )?(?:to|in|into) |(?:use|try) )?(?:(?:to|in|into) )?(?:the |my )?([^,.;!?]{1,60}?)( (?:T3 )?(?:thread|agent))?[.!?]*$/i.exec(plain(said));
	// A name has none of these: with one, there's something to do as well, or it's a new thread or a side chat.
	return m && (m[1] || m[3]) && !/\b(?:the|my|an?|and|or|then|to|in|into|on|for|about|with|it|this|that|new|fresh|separate|another|side)\b/i.test(m[2]) && !vague(m[2]) ? m[2] : undefined;
}
const SECOND = /\b(?:and|then) (?:open|bring|show|switch|take me|go to|send|call|tell|ask|message|click|press)\b/i, RETRACTED = /\b(?:but|instead|actually|never mind|forget it|don['’]?t|do not|not to|my (?:files|photos|messages|downloads)|texted|emailed)\b/i;
/** He took it back, or wants something else too: for the brain, not a shortcut. */
export const mixed = (words: string) => SECOND.test(words) || RETRACTED.test(words);
/** The same for a side chat, where "and ask" is how he gives its question. */
export const mixedSide = (said: string) => { const s = plain(said); return mixed(/^(?:ask|say|tell)\b/i.test(s) ? s : s.replace(/(\bside[- ]?(?:chat|thread|conversation)\b[^,.;!?]*?,? )(?:(?:and|then) )+(?=(?:ask|say|tell)\b)/i, "$1")); };

/** A direct command needs no round trip to choose a tool. The session still checks his
 *  second listen and speaker exactly as for any other job. Leave compound requests to the brain. */
export function directJob(words?: string) {
	if (!words || mixed(words)) return;
	const s = words.replace(/^(?:hey[, ]+)?(?:riff[, ]+)?(?:(?:can|could|would) you |please )?/i, "").trim();
	if (/^(?:no[, ]+)?(?:the )?other (?:t3 )?thread[.!]?$/i.test(s)) return "other";
	const m = /^(?:(?:tell|ask|message) |(?:pass|send|relay|forward) (?:it|this|that)(?: along)? to )(?:(?:the|my) )?(?:t(?:3| three) )?([\p{L}\p{N}][\p{L}\p{N} .'’_-]{0,60}?) (?:t3 )?thread\b(.*)$/iu.exec(s);
	if (!m || /^(?: for| about| called| named| with| in | that has| that was)/i.test(m[2]) || /\b(?:and|to|or|as|from|an?|new|side)\b/i.test(m[1])) return;
	if (/^(?:tell|ask|message) /i.test(s) && !/\w/.test(m[2])) return;
	return /^this$/i.test(m[1]) ? "here" : /^(?:that|same)$/i.test(m[1]) ? "that" : vague(m[1]) && !/^other$/i.test(m[1]) ? undefined : m[1];
}

/** How he puts right what he just sent. place: that was the wrong thread. words: he was misheard, so it's about the same one unless he names
 *  another. maybe: a plain "no" or "instead", which could be about anything, so only the same thread's message is changed by it. */
export function corrects(said: string): "place" | "words" | "maybe" | undefined {
	if (/\bwrong (?:thread|chat|agent)\b|\b(?:not|instead of) (?:(?:in|to) )?(?:that|this|the)(?: \S+){0,4} (?:thread|agent|chat)\b|^\W*(?:no\W+)*not there\b/i.test(said)) return "place";
	if (/^\W*(?:no\W+)*(?:i|what i) (?:said|meant)\b/i.test(said)) return "words";
	if (/^\W*(?:no|nope)\b(?! (?:problem|worries|rush|need))|\binstead\W*$/i.test(said)) return "maybe";
}
/** "Send that to the menu thread", right after sending it: it was meant for there. "This" is what he's looking at. */
export const moves = (s: string) => /^(?:send|move|give|pass) (?:that|it)(?: message)? (?:over )?to\b/i.test(plain(s)) && !/\b(?:too|also|as well)\b/i.test(s);
/** What he asks about the last thing he sent. */
export function aboutSend(said?: string): "where" | "open" | "undo" | undefined {
	const s = said && plain(said).replace(/[.!?,]+$/, ""); if (!s) return;
	if (/^(?:where (?:did|does|has|is|was) (?:that|it|this|my message)(?: just)? (?:go|gone|sent|end up|land)(?: to)?|where['’]?d (?:that|it) go|(?:where|which (?:thread|agent|one|chat)) did (?:you|that|it) (?:just )?(?:send|put|go)(?: (?:that|it|this))?(?: to| in)?|(?:what|which) thread (?:did (?:that|it) go|was (?:that|it) sent) (?:to|in)|did (?:that|it) (?:send|go through|get (?:sent|there|through)))$/i.test(s)) return "where";
	if (/^(?:open|show(?: me)?|take me to|go to|pull up|bring up) (?:it|that|that thread|the thread|the thread you (?:just )?(?:sent|put) (?:that|it) (?:to|in)|where (?:that|it) went)$/i.test(s)) return "open";
	if (/^(?:(?:take|pull|get|call) (?:that|it)(?: (?:message|one))? back|(?:unsend|recall|withdraw) (?:that|it|the (?:last )?message)|(?:cancel|delete|undo) (?:that|the last|my last|the) (?:message|send)|don['’]?t send (?:that|it)|(?:i )?didn['’]?t mean to send (?:that|it))$/i.test(s)) return "undo";
}

/** One thing he sent, by exactly what T3 said about it. */
export type Receipt = { request: string; at: number; kind: "thread" | "new" | "side"; state: "sending" | "sent" | "unsure" | "back" | "stopped" | "failed"; words: string; title: string;
	host?: string; environmentId?: string; threadId?: string; messageId?: string; runId?: string; delivery?: string; read?: boolean; link?: string; result?: string; doneAt?: number };
export class Receipts {
	constructor(/** Newest first, by when he said it. */ public all: Receipt[], private save: () => void) {}
	add(r: Receipt) { this.all = [r, ...this.all].slice(0, 60); this.save(); return r; }
	set(r: Receipt | undefined, change: Partial<Receipt>) { if (r) { Object.assign(r, change); this.save(); } }
	get last() { return this.all.find(r => r.state !== "failed"); }
}

/** Where a send ends up once it's settled. */
export type To = { thread: Thread } | { fresh: Home } | { side: Thread };
/** A project to start a thread in, and the group to put it in. */
export type Home = { projectId: string; project: string; environmentId?: string; host: string; group?: string };
export type Held = { words: string; note?: string; data?: object; jpeg?: string; /** It's feedback on this app (feedback.ts). */ feedback?: { key: string; name: string } };
/** Two or more fit, so nothing was sent. Each choice says where it would go. */
export class Which extends Error { constructor(message: string, readonly choices: { label: string; to: To }[], /** What goes once he picks, when that's more than he said just now: an earlier send was wrong and has been taken back. */ public held?: Held) { super(message); } }
