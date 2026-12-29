// The edit language Astra speaks: one operation per line, so each runs as soon as its newline arrives.
// Multi-line bodies sit between `<<<` and `>>>`, and are usable while still streaming.
export type Pos = "before" | "after" | "start" | "end";
export type Op =
	| { t: "css"; css: string }
	| { t: "text"; id: string; text: string; old?: string }
	/** Restyle one element. `only` leaves the others that share its code alone. `state` is a pseudo-class such as ":hover". */
	| { t: "style"; id: string; css: string; only?: boolean; state?: string }
	/** Work on a real site that can't be previewed: new behavior, data, logic. The source writer gets the brief. */
	| { t: "code"; id: string; brief: string }
	| { t: "attr"; id: string; name: string; value: string | null }
	| { t: "insert"; id: string; pos: Pos; html: string }
	| { t: "replace"; id: string; html: string }
	| { t: "page"; html: string }
	| { t: "remove"; id: string }
	| { t: "move"; id: string; pos: Pos; ref: string }
	| { t: "copy"; id: string; pos: Pos; ref: string }
	| { t: "font"; spec: string }
	| { t: "title"; text: string }
	| { t: "tweak"; name: string; min: number; max: number; unit: string; label: string };
/** Alternatives replace the edits made in the same answer. One without edits means "keep it as it is". */
export type Option = { label: string; ops: Op[]; raw: string };
export type Ask = { question: string; options: Option[] };
/** `say` grows while it streams. Each finished line in it ends with a newline. */
export type Reply = { say?: string; ask?: Ask; pick?: number; answer?: string; voice?: string };
export type Parsed = Reply & { ops: Op[]; agent?: boolean; /** Show or hide the phone view. */ phone?: boolean; finished?: boolean; allow?: boolean; at?: string; heard?: string; undo: number; redo: number; deep?: string; bad: string[] };

/** Cut an unfinished tag, script or comment off the end of streaming HTML. */
export function trimHtml(html: string) {
	for (const [open, close] of [["<script", "</script>"], ["<style", "</style>"], ["<!--", "-->"]]) {
		const i = html.lastIndexOf(open);
		if (i >= 0 && !html.includes(close, i)) html = html.slice(0, i);
	}
	return html.lastIndexOf("<") > html.lastIndexOf(">") ? html.slice(0, html.lastIndexOf("<")) : html;
}

/** Keep only whole top-level rules of streaming CSS. */
export function trimCss(css: string) {
	let depth = 0, end = 0;
	for (let i = 0; i < css.length; i++) {
		if (css[i] === "{") depth++;
		else if (css[i] === "}" && --depth === 0) end = i + 1;
	}
	return css.slice(0, end);
}

const ID = String.raw`@(\.?[\w-]+)`; // @12 from PAGE, or @.class for something made in the same answer
const unquote = (s: string) => /^"[^]*"$/.test(s) ? s.slice(1, -1) : s;

export function parseOps(raw: string, done: boolean): Parsed {
	const out: Parsed = { ops: [], undo: 0, redo: 0, bad: [] };
	const lines = raw.split("\n");
	if (!done) lines.pop(); // the last line is still being written
	const tail = done ? "" : raw.slice(raw.lastIndexOf("\n") + 1);
	let ops = out.ops, option: Option | undefined; // the lines after an `option` belong to it
	for (let i = 0; i < lines.length; i++) {
		const from = i;
		let line = lines[i].trim(), body: string | undefined;
		if (!line || line.startsWith("```")) continue;
		// A body belongs on lines of its own, but its first or last often shares one with the marks.
		const head = /^((?:css|page|deep)|(?:insert|replace|code|text)\s+[^"<]*?)\s*<<<(.*)$/.exec(line);
		if (head) {
			const part: string[] = [], ends = (l: string) => l.trimEnd().endsWith(">>>");
			let open = true, l = head[2];
			for (;;) {
				if (ends(l)) { open = false; l = l.trimEnd().slice(0, -3); }
				if (l.trim() || (part.length && open)) part.push(l);
				if (!open || ++i >= lines.length) break;
				l = lines[i];
			}
			body = [...part, ...(open && !done ? [tail] : [])].join("\n");
			line = head[1].trim();
			if (open) body = line === "css" ? trimCss(body) : trimHtml(body);
		}
		const verb = line.split(/\s/, 1)[0], rest = line.slice(verb.length).trim();
		let m: RegExpExecArray | null;
		if (verb === "css") { const css = body ?? rest; if (css.trim()) ops.push({ t: "css", css }); }
		else if (verb === "token" && (m = /^(--[\w-]+)[:\s]+(.+?);?$/.exec(rest))) ops.push({ t: "css", css: `:root { ${m[1]}: ${m[2]}; }` });
		else if (verb === "style" && (m = new RegExp(`^${ID}\\s+(only\\s+)?(?:(:[\\w-]+)\\s+)?\\{?\\s*([\\w-]+\\s*:.*?)\\s*\\}?$`).exec(rest))) ops.push({ t: "style", id: m[1], css: m[4], ...(m[2] && { only: true }), ...(m[3] && { state: m[3] }) });
		else if (verb === "code" && (m = new RegExp(`^${ID}\\s*(.*)$`).exec(rest))) ops.push({ t: "code", id: m[1], brief: unquote(body ?? m[2]) });
		else if (verb === "text" && (m = new RegExp(`^${ID}\\s+"(.+?)"\\s*=>\\s*"(.*)"$`).exec(rest))) ops.push({ t: "text", id: m[1], old: m[2], text: m[3] });
		else if (verb === "text" && (m = new RegExp(`^${ID}\\s+(.*)$`).exec(rest))) ops.push({ t: "text", id: m[1], text: unquote(body ?? m[2]) });
		else if (verb === "attr" && (m = new RegExp(`^${ID}\\s+([\\w:-]+)(?:\\s*=\\s*|\\s+)(.*)$`).exec(rest))) ops.push({ t: "attr", id: m[1], name: m[2], value: m[3] === "none" ? null : unquote(m[3]) });
		else if (verb === "insert" && (m = new RegExp(`^${ID}\\s+(before|after|start|end)\\s*(.*)$`).exec(rest))) ops.push({ t: "insert", id: m[1], pos: m[2] as Pos, html: body ?? m[3] });
		else if (verb === "replace" && (m = new RegExp(`^${ID}\\s*(.*)$`).exec(rest))) ops.push({ t: "replace", id: m[1], html: body ?? m[2] });
		else if (verb === "page" && body !== undefined) ops.push({ t: "page", html: body });
		else if (verb === "remove" && (m = new RegExp(`^${ID}$`).exec(rest))) ops.push({ t: "remove", id: m[1] });
		else if ((verb === "move" || verb === "copy") && (m = new RegExp(`^${ID}\\s+(before|after|start|end)\\s+${ID}$`).exec(rest))) ops.push({ t: verb, id: m[1], pos: m[2] as Pos, ref: m[3] });
		else if (verb === "font" && /^[\w +:;,.@-]+$/.test(rest)) ops.push({ t: "font", spec: rest });
		else if (verb === "title") ops.push({ t: "title", text: unquote(rest) });
		else if (verb === "tweak" && (m = /^(--[\w-]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(\S+)\s+(.+)$/.exec(rest))) ops.push({ t: "tweak", name: m[1], min: +m[2], max: +m[3], unit: m[4] === "none" ? "" : m[4], label: unquote(m[5]) });
		else if (verb === "at" && (m = new RegExp(`^${ID}`).exec(rest))) out.at ??= m[1];
		else if (verb === "agent") out.agent = true;
		else if (verb === "heard") { out.heard = unquote(rest); ops = out.ops; option = undefined; }
		else if (verb === "say") out.say = `${out.say ?? ""}${unquote(rest)}\n`;
		else if (verb === "ask") out.ask = { question: unquote(rest), options: [] };
		else if (verb === "option" && out.ask) { out.ask.options.push(option = { label: unquote(rest), ops: [], raw: "" }); ops = option.ops; continue; }
		else if (verb === "pick") out.pick = parseInt(rest) || undefined;
		else if (verb === "answer") out.answer = unquote(rest);
		else if (verb === "voice") out.voice = rest;
		else if (verb === "undo") out.undo = Math.max(1, parseInt(rest) || 1);
		else if (verb === "redo") out.redo = Math.max(1, parseInt(rest) || 1);
		else if (verb === "phone") out.phone = rest !== "off";
		else if (verb === "finished") out.finished = true;
		else if (verb === "allow") out.allow = true;
		else if (verb === "deep") out.deep = body ?? rest;
		else if (verb !== "none") out.bad.push(line.slice(0, 120));
		if (option) option.raw += lines.slice(from, i + 1).join("\n") + "\n";
	}
	// Speech can start before its line is finished.
	const saying = /^\s*say\s+"?([^"]*)/.exec(tail);
	if (saying?.[1]) out.say = (out.say ?? "") + saying[1];
	return out;
}
