import type { Vocabulary } from "./context.ts";
import type { Step } from "../mac/plan.ts";

/** Never edit the words of a command in a shell or of a step being approved. */
export const draft = (s: Step, app: string) => s.act === "type" && typeof s.text === "string" && !s.risky && !/[\r\n]/.test(s.text) &&
	!/terminal|iterm|warp|ghostty|alacritty|wezterm|kitty/i.test(s.app ?? app);

// Compare *their* words, not all possible spellings on the screen. Keep numbers out of the spelling contest:
// yesterday's price or the date he's changing is much likelier to be visible than the new one.
const units = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const tens = "x x twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const tokens = (s: string) => {
	const out: string[] = [];
	for (const w of s.toLowerCase().match(/\d+(?:\.\d+)?|[\p{L}]+(?:['’][\p{L}]+)?/gu) ?? []) {
		if (/^(?:u+h+|u+m+|erm|hmm+)$/.test(w)) continue;
		const n = units.indexOf(w), t = tens.indexOf(w);
		if (t > 1) out.push(String(t * 10));
		else if (n > 0 && n < 10 && /^[2-9]0$/.test(out.at(-1) ?? "")) out.push(String(Number(out.pop()) + n));
		else out.push(n < 0 ? w : String(n));
	}
	return out;
};

type Choice = { first: string; second: string; use: string; unsure: boolean };
/** Line up common words on both sides, even when one listen missed a filler or split a name. Only isolated substitutions:
 *  never turn an insertion/deletion (especially a missing "not") into a rewrite. */
function compare(first: string, second: string, vocab: Vocabulary) {
	const a = tokens(first), b = tokens(second), changes: Choice[] = [];
	if (!b.length || a.length > 256 || b.length > 256) return changes;
	const common = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
	for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
		common[i][j] = a[i] === b[j] ? 1 + common[i + 1][j + 1] : Math.max(common[i + 1][j], common[i][j + 1]);
	for (let i = 0, j = 0, left = 0, right = 0; i <= a.length && j <= b.length;) {
		if (i < a.length && j < b.length && a[i] !== b[j]) {
			if (common[i + 1][j] > common[i][j + 1]) i++; else j++;
			continue;
		}
		if (i === a.length || j === b.length) { i = a.length; j = b.length; }
		if (i === left + 1 && j === right + 1) {
			const x = a[left], y = b[right], numeric = /^\d/.test(x) && /^\d/.test(y);
			const safe = (s: string) => /^[a-z]{3,30}$/.test(s) && !/^(?:and|the|not|never|don|yes|stop|cancel|type|write|click|send|delete|remove|set|make|change|this|that|from|for|with|now|then)$/.test(s);
			if ((numeric || safe(x) && safe(y)) && !a.includes(y) && !b.includes(x) && a.indexOf(x) === a.lastIndexOf(x) && b.indexOf(y) === b.lastIndexOf(y)) {
				const old = numeric ? 0 : vocab.rank(x), fresh = numeric ? 0 : vocab.rank(y);
				changes.push({ first: x, second: y, use: old > fresh ? x : y, unsure: old === fresh });
			}
		}
		left = ++i; right = ++j;
	}
	return changes;
}

/** A disagreement can change written copy only. Never a target, a key, an address, the old side of a replacement or an action. */
export class Copy {
	private choices: Choice[];
	used?: string;
	missed?: string;
	constructor(first: string, second: string, vocab: Vocabulary) { this.choices = compare(first, second, vocab); }

	text(value: string) {
		if (!this.choices.length || /(?:https?:\/\/|\S@\S)/i.test(value)) return value;
		return value.replace(/(?<![\w@./-])(?:[a-z]+|\d+(?:\.\d+)?)(?![\w@/-]|\.[\w])/gi, w => {
			const word = w.toLowerCase(), c = this.choices.find(c => word === c.first || word === c.second);
			if (!c) return w;
			const result = c.use === word ? w : /^[A-Z]/.test(w) ? c.use[0].toUpperCase() + c.use.slice(1) : c.use;
			if (result !== w) this.missed = w;
			if (c.unsure) this.used = result;
			return result;
		});
	}

	/** A late listen mustn't repeat an edit or overwrite work since then. Only an exact, still visible text node
	 *  Riff just wrote may be corrected. The page checks the old value again when applying the swap. */
	late(ops: string, describe: () => string) {
		const proposed = this.page(ops);
		if (proposed === ops) return;
		const lines = ops.split("\n"), fresh = proposed.split("\n"), screen = describe().split("\n"), patch: string[] = [];
		for (const [i, line] of lines.entries()) {
			if (line === fresh[i]) continue;
			const text = /^text @(\d+) "(?:[^"]+" => ")?([^"]+)"$/, was = text.exec(line), now = text.exec(fresh[i]);
			if (!was || !now) return;
			const node = new RegExp(`^\\s*<\\w+ @${was[1]}(?: [^>]*)?>(.*)$`);
			if (!screen.some(s => node.exec(s)?.[1] === was[2])) return;
			patch.push(`text @${was[1]} "${was[2]}" => "${now[2]}"`);
		}
		return patch.join("\n");
	}

	page(ops: string) {
		// A code brief often quotes both old and new copy. Keep its instructions out of the comparison.
		if (ops.includes("<<<")) return ops;
		return ops.replace(/^([ \t]*(text|code)[ \t]+@\d+[ \t]+(?:"[^"\n]*"[ \t]*=>[ \t]*)?)(.*)$/gm, (_, lead, op, body: string) => {
			if (op === "text") return lead + this.text(body);
			const quoted = /^".*"$/.test(body), brief = quoted ? body.slice(1, -1) : body;
			const revised = brief.replace(/‘[^’]+’|“[^”]+”|"[^"]+"|(?<!\w)'(?:[^'\n]|(?<=\w)'(?=\w))+'(?!\w)/g, (s, i) =>
				/\b(?:from|replace|currently|was)\s*$/i.test(brief.slice(0, i)) ? s : this.text(s));
			return lead + (quoted ? '"' + revised + '"' : revised);
		});
	}
}
