// What follows a "?" or "#" in an address can be private: a token, a search, a whole draft. bare() drops it. Hidden swaps it for
// a marker such as "/order?~hidden1~" and puts it back in the answer, so an address a model copies into its edit still works.
// Everything here takes one pass, as it runs on whole pages while everyone waits.
type To = (tail: string) => string;
const ADDRESS = /(?<![\w-])(?:xlink:)?(?:href|src|action|formaction|poster|cite|(?:image)?srcset|data-[\w-]{0,40}(?:url|href|src|link)[\w-]{0,20})\s{0,3}=\s{0,3}(["'])/gi;
const MARK = /[?#]/g, next = (s: string, from: number) => { MARK.lastIndex = from; return MARK.exec(s)?.index ?? -1; };

/** Stands in for the rest of an address that arrived cut short. It can be read, but never saved. */
export const CUT = "?~cut~";
/** A login in an address: //name:password@host */
const LOGIN = /(?<=\/\/)[^\s"'<>/@?#]+(?=@)/g;
/** Running text, a word at a time. Each url( in CSS is one of its own, up to its closing bracket. */
const WORD = /(?<![\w=?&#/%-])url\([^\s"<>)]*|(?:(?!(?<![\w=?&#/%-])url\()[^\s"<>])+/gi;
/** The sentence's own full stop, comma or bracket isn't part of an address. A bracket the address opened itself is. */
function ends(w: string, from: number) {
	const quote = w.slice(from).search(/&(?:quot|apos|#3[49]);\W*$/);
	let end = quote > 0 ? from + quote : w.length, open = 0;
	for (let i = from; i < end; i++) open += +(w[i] === "(") - +(w[i] === ")");
	while (end > from + 1 && (w[end - 1] === ")" ? open < 0 : /[.,;:!?\]}'’*]/.test(w[end - 1]))) if (w[--end] === ")") open++;
	return end;
}

/** All of an attribute's value is one address, whatever is in it. */
function address(v: string, to: To) {
	const i = next(v, 0);
	if (i < 0 || i === v.length - 1 || (v[i] === "#" && !i && !/[/!=?]/.test(v))) return v; // a plain #section says nothing
	return v.slice(0, i) + to(v.slice(i));
}
/** A word in running text that looks like an address. What follows its first ? or # goes, up to the next space. */
function word(w: string, to: To) {
	const slash = w.indexOf("/"), lastSlash = w.lastIndexOf("/"), equals = w.lastIndexOf("=");
	for (let i = next(w, 0); i >= 0 && i < w.length - 1; i = next(w, i + 1)) {
		const near = w.slice(i, i + 10), section = w[i] === "#";
		if (section && (w[i - 1] === "&" || /[:,([]/.test(w[i - 1] ?? "") && /^#[\da-f]{3,8}(?!\w)/i.test(near))) continue; // &#39; and colours
		if ((slash >= 0 && slash < i) || equals > i || (section && lastSlash > i) || /[\w-]\.[a-z]{2,24}(?::\d+)?$/i.test(w.slice(Math.max(0, i - 40), i))) { const end = ends(w, i); return end - i < 2 ? w : w.slice(0, i) + to(w.slice(i, end)) + w.slice(end); }
	}
	return w;
}
function cut(s: string, hidden: To) {
	const to: To = tail => tail === CUT ? tail : hidden(tail), words = (t: string) => t.replace(WORD, w => word(w, to));
	s = s.replace(LOGIN, hidden);
	let out = "", at = 0;
	for (const m of s.matchAll(ADDRESS)) {
		if (m.index < at) continue;
		const from = m.index + m[0].length, end = s.indexOf(m[1], from), until = end < 0 ? s.length : end; // cut short before it got here, it runs on to the end
		const value = s.slice(from, until);
		out += words(s.slice(at, from)) + (/srcset/i.test(m[0]) ? value.replace(/\S+/g, v => address(v, to)) : address(value, to)); at = until;
	}
	return out + words(s.slice(at));
}
export const bare = (s: string) => cut(s, tail => (/^[?#]/.test(tail) ? tail[0] : "") + "…");

/** One request's markers. They mean nothing anywhere else. */
export class Hidden {
	#tails = new Map<string, string>(); #ids = new Map<string, string>();
	constructor(private tag = "") {}
	hide = (s: string) => cut(s, tail => {
		let id = this.#ids.get(tail);
		if (!id) { this.#ids.set(tail, id = `${/^[?#]/.test(tail) ? tail[0] : ""}~hidden${this.tag}${this.#ids.size + 1}~`); this.#tails.set(id, tail); }
		return id;
	});
	/** Throws when a marker is broken or isn't one of these. One that was already in `was`, letter for letter, may stay. */
	reveal(s: string, was = "") {
		if (s.split(CUT).length > was.split(CUT).length) throw new Error("that link’s address is too long for me to copy, so nothing was changed.");
		const marks = /[?#]~h\w*~?|~hidden\w*~?/g, old = new Set(was.match(marks));
		return s.replace(marks, m => {
			const tail = this.#tails.get(m) ?? (old.has(m) ? m : undefined);
			if (tail === undefined) throw new Error("part of a link’s address got lost, so nothing was changed.");
			return tail;
		});
	}
}
type Text = { type: string; text?: string };
/** Ask a model without showing it any of that. Its answer comes back with the real addresses. */
export const discreet = <I extends { parts?: any[]; onText?: (all: string) => void }, R extends { text: string }>(ask: (input: I) => Promise<R>) => async (input: I): Promise<R> => {
	const h = new Hidden(), { onText } = input;
	const r = await ask({ ...input, parts: input.parts?.map((p: Text) => p.type === "input_text" ? { ...p, text: h.hide(p.text!) } : p),
		// Only whole lines count until it's done, and what's wrong with one is said at the end.
		onText: onText && (all => { const end = all.lastIndexOf("\n") + 1; let lines; try { lines = h.reveal(all.slice(0, end)); } catch { return; } onText(lines + all.slice(end)); }) });
	return { ...r, text: h.reveal(r.text) };
};
