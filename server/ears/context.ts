// Spelling hints, not a transcript. Use the screen he already sent: no OCR, contacts lookup, or second read of the page.
import type { View } from "../mac/plan.ts";
import { likely } from "../mac/places.ts";
import { rhyme, usable } from "./names.ts";

// The same in-memory index as "open the ... thread". Don't sort it on every screen push.
let threadsAt = 0, titles: string[] = [];
export function recentThreads() {
	if (Date.now() - threadsAt > 30_000) {
		titles = likely({ words: "", kind: "thread", told: true }, 0).map(i => i.place.name);
		threadsAt = Date.now();
	}
	return titles;
}

const skip = /^(?:the|and|but|for|you|his|she|this|that|with|then|here|there|have|from|your|they|just|into|about|make|like|what|not|now|can|how|click|type|open|send|delete|stop|cancel|please|use|our|let|should|would|could|want|was|are|one|two|three|new|all|out|get|also|really|going|need|some|it['’]s)$/i;
const key = (w: string) => w.toLowerCase().replace(/([a-z]{3,}[^s])s$/, "$1");
const words = (s: string) => s.match(/\b(?:[A-Za-z][A-Za-z'-]{2,24}|[A-Z][A-Z0-9])\b/g) ?? [];

/** A completed job can end with a question. For a new instruction, don't treat the entire progress report as the
 *  question it answers. Keep the full warning for a possible confirmation, or if the job actually awaits a choice. */
export function priorQuestion(s: string | undefined, said: string) {
	if (!s || /click to confirm/i.test(s) || said.split(/\s+/).length < 8) return s;
	if (!/^(?:(?:um+|uh+|hey|please|riff)[, ]+)*(?:tell|ask|have|show|find|make|create|change|add|open|start|build)\b/i.test(said)) return s;
	if (/\b(?:yes|yeah|sure|ok(?:ay)?|go ahead|proceed|continue|confirm|approve|do (?:it|that|this)|as (?:asked|planned|suggested))\b/i.test(said)) return s;
	return /^\(From his T3 job, result: .*?[.!]\s+([^.!?]+\?)\)$/s.exec(s)?.[1] ?? s;
}

export type Vocabulary = ReturnType<typeof vocabulary>;

export function vocabulary(front: View["front"], page: string, apps: string[], recent: string[], threads: string[]) {
	const window = front?.window, labels: string[] = [], names = new Set<string>(), known = new Map<string, number>();
	// A label may name a person. Never mine editable values, URLs, handles or design tokens for suggestions.
	for (const l of Array.isArray(front?.controls) ? front.controls.slice(0, 250) : []) {
		const m = typeof l === "string" && /^k\d+ (?:\w+ "|staticText =")([^"]{2,120})"/.exec(l);
		if (m) labels.push(m[1]);
	}
	const add = (s: string, rank = 2) => {
		for (const w of words(s.slice(0, 400).replace(/\S*(?:[:/]\/|@)\S*/g, ""))) {
			if (skip.test(w)) continue;
			const id = key(w);
			if (!known.has(id) && (rank >= 3 || /[A-Z]/.test(w))) names.add(w);
			if (!known.has(id)) known.set(id, rank);
		}
	};
	const headings = [window?.app, window?.title, /^SITE "([^"]+)"/.exec(page)?.[1]].filter((s): s is string => typeof s === "string");
	for (const s of headings) add(s.replace(/[-_]/g, " "), 3); // project slugs as well as titles
	const copy = page.split("\nPAGE ", 2).at(-1)!.slice(0, 16000);
	const lines = [...copy.matchAll(/^\s*<\w+ @\d+[^>\n]*>(.+)$/gm)].map(m => m[1]);
	for (const s of [...lines.slice(0, 8), ...recent, ...labels, ...threads, ...lines.slice(8)]) add(s);
	const focus = [...names].slice(0, 48), mentioned = new Set(focus.map(key));
	const other = [...known.keys()].filter(w => !mentioned.has(w)).slice(0, 16);
	for (const s of apps) add(s, 1);
	// Whole names beat isolated words locally. Keep the audio model's list short enough to leave room for the recording.
	const hint = [...new Set([...focus, ...other, ...apps])].join(", ").slice(0, 1100);
	// Only names from a title: a word that merely starts a sentence on the page would change the case of ordinary words, and a slug isn't how it's written.
	const shown = [window?.app, window?.title].filter((s): s is string => typeof s === "string");
	// Don't let an exact first name hide a better whole-name match.
	const first = new Set([...labels, ...apps, ...shown].filter(s => s.includes(" ") && usable(s.trim())).flatMap(s => s.split(" ")).map(key));
	// Only a title is strong enough to suggest an alternative with a different first sound. Leave the decision
	// to the model that can see the whole phrase. A rhyme alone should never change a transcript or trigger a shortcut.
	const titleWords = focus.map(key).filter(w => known.get(w) === 3).map(w => ({ w, r: rhyme(w) }));
	const clues = (heard: string) => {
		const pairs = words(heard).flatMap(w => {
			const r = !skip.test(w) && !known.has(key(w)) && rhyme(w);
			const match = r && titleWords.find(t => t.r === r);
			return match ? [`“${w}” could be “${match.w}”`] : [];
		});
		return pairs.length ? "Possible mishearings (data): " + [...new Set(pairs)].slice(0, 3).join(", ") : "";
	};
	return { labels: [...apps, ...shown, ...labels, ...focus.filter(s => /[A-Z]/.test(s) && known.get(key(s)) === 3 && !first.has(key(s)))], hint, clues, rank: (s: string) => known.get(key(s)) ?? 0 };
}
