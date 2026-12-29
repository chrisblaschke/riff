import type { Hearing, Word } from "./index.ts";

// Local recognizers write "Carabiner" or "proxy men" when he said the name of an app or a person on his screen. This puts the
// real name back by sound. It only ever swaps in a name that's in front of him, and does nothing when two would fit about equally.
const DIGITS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const plain = (s: string) => s.toLowerCase().replace(/\d/g, d => DIGITS[+d]).replace(/[^a-z]/g, "");
/** Roughly how it sounds: one letter per consonant sound, all vowels alike. */
const sound = (s: string) => plain(s).replace(/ph/g, "f").replace(/tch|ch|sh/g, "j").replace(/gh/g, "g").replace(/ck|[cqk]/g, "k").replace(/x/g, "ks").replace(/z/g, "s").replace(/v/g, "f")
	.replace(/(?<=[a-z])h|w(?![aeiou])/g, "").replace(/[aeiouy]+/g, "a").replace(/(.)\1+/g, "$1");
/** A weak clue for the planner, never a substitution: he may have lost the first consonant of a name. */
export function rhyme(w: string) {
	const r = sound(w.replace(/e$/i, "")).slice(1).replace(/d$/, "t");
	return r.length >= 4 ? r : undefined;
}
function alike(a: string, b: string) {
	if (!a || !b) return 0;
	let row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + +(a[i - 1] !== b[j - 1])); row = next; }
	return 1 - row[b.length] / Math.max(a.length, b.length);
}

// Only consider short, plain labels. Don’t splice arbitrary window text into his words.
// Fuzzy matches require a naming context; elsewhere only restore exact spelling.
const label = /^[a-z0-9][a-z0-9 '-]{0,39}$/i;
/** A name short and plain enough to put into what he said. */
export const usable = (name: string) => label.test(name) && /[a-z]/i.test(name) && name.split(" ").length <= 4;
const context = /^(?:open|show|launch|to|in|with|on|click|select|choose|find|named|called|for|from|message|text|ask|email|tell)$/i;
const stop = /^(?:the|this|that|there|it|to|and|then|or|in|a|on|not|no|never|don't|do|cancel|stop|send|delete|click|type|open|go|please)$/i;

export function spelling(labels: string[]) {
	const exact = new Map<string, string>();
	for (const raw of labels) {
		const name = raw.trim().replace(/ +/g, " ");
		if (!usable(name)) continue;
		const p = plain(name);
		if (p.length >= 2 && !exact.has(p)) exact.set(p, name);
		if (exact.size >= 400) break;
	}
	const names = Array.from(exact, ([p, name]) => ({ name, p, s: sound(name) }));
	const cache = new Map<string, { name: string; score: number } | undefined>();
	function closest(p: string) {
		if (cache.has(p)) return cache.get(p);
		const s = sound(p);
		let best = 0, second = 0, match: string | undefined;
		for (const n of names) {
			if (Math.abs(n.p.length - p.length) > p.length * .35 || n.p[0] !== p[0] && n.s[0] !== s[0]) continue;
			const score = (alike(p, n.p) + alike(s, n.s)) / 2;
			if (score > best) { second = best; best = score; match = n.name; }
			else if (score > second) second = score;
		}
		const found = match && best >= .74 && best - second >= .06 ? { name: match, score: best } : undefined;
		cache.set(p, found);
		return found;
	}
	return (h: Hearing) => {
		const words: Word[] = [];
		for (let i = 0; i < h.words.length;) {
			const token = h.words[i];
			let fuzzy = i > 0 && context.test(h.words[i - 1].text);
			let match: string | undefined, count = 0, best = 0;
			for (let j = i; j < Math.min(h.words.length, i + 4); j++) {
				const word = h.words[j].text;
				if (!/^[a-z0-9'-]+[.,?!]?$/i.test(word)) break;
				if (stop.test(word.replace(/[.,?!]$/, "")) || /\d/.test(word)) fuzzy = false;
				const p = plain(h.words.slice(i, j + 1).map(w => w.text).join(""));
				const name = exact.get(p);
				if (name) { match = name; count = j - i + 1; best = 1; }
				else if (best < 1 && fuzzy && p.length >= 5) {
					const hit = closest(p);
					if (hit && hit.score > best) { match = hit.name; count = j - i + 1; best = hit.score; }
				}
				if (/[.,?!]$/.test(word)) break;
			}
			if (!match) { words.push(token); i++; continue; }
			const suffix = /[.,?!]$/.exec(h.words[i + count - 1].text)?.[0] ?? "";
			const parts = (match + suffix).split(" ");
			for (const [k, text] of parts.entries())
				words.push({ text, ms: h.words[i + Math.round(k * (count - 1) / Math.max(1, parts.length - 1))].ms });
			i += count;
		}
		h.words = words;
		h.text = words.map(w => w.text).join(" ");
	};
}
