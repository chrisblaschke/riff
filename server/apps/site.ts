// A real site as something the engine can edit. The document is the list of Riff's changes. The browser previews the ones
// the source doesn't show yet, and `save` makes the project's files match the list: new ones written, missing ones undone.
import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { limits, LimitError } from "../astra.ts";
import type { Change, Doc, Edit } from "../doc.ts";
import { putMedia, type Ready } from "../media.ts";
import type { Op } from "../ops.ts";
import type { Host, Page, Past, Place } from "../page.ts";
import { declsOf, parse, sheets, tokens } from "./css.ts";
import { attr, Draft, find, copy, insert, move, remove, replace, newRule, rule, style, styleFiles, token, wording } from "./edits.ts";
import type { Fact, OpFact } from "./facts.ts";
import { home, type Site } from "./find.ts";
import { changed, Project } from "./project.ts";
import { Remote } from "./remote.ts";
import { SITE } from "./prompt.ts";
import { spotIn } from "./spots.ts";
import { Tailwind } from "./tailwind.ts";
import { broken, Cannot, write, type Todo } from "./writer.ts";
import { CUT } from "../private.ts";

type Step = { file: string; before: string; after: string; /** Lines Riff wrote, so they aren't mistaken for someone else's. */ added?: string[] };
type Entry = { n: number; heard: string; ops: Op[]; steps: Step[]; changes: Change[]; landed?: boolean; why?: string; tries?: number; at?: number; by?: string; facts?: OpFact[]; /** What the source writer says it couldn't do of it. */ left?: string; /** Riff Live's. Once written it's never written again by itself. */ once?: boolean };
const KEEP = 100;
/** Whoever asked for it doesn't want it any more. */
class Refused extends Error {}
/** The page sends at most 80 characters of a link, so at 80 there's probably more, and a copy of it would lead nowhere. */
const cutShort = (href: string) => href.split(/[?#]/)[0] + CUT;

export class SitePage implements Page {
	readonly prompt = SITE; readonly renders = false;
	host?: Host;
	#project!: Project; #remote?: Remote; #tw?: Promise<Tailwind | undefined>;
	// A stopped id stays fenced even if an older snapshot reaches the save
	// queue afterwards. Saved entries may still be explicitly undone.
	#stopped = new Set<number>();
	#journal: Entry[] = []; #shelf = new Map<number, Entry>(); #wanted = new Set<number>(); #writing = new Map<number, AbortController>(); /** The ones being written that reach across files. */ #broad = new Set<number>();
	/** Edits they said to make over uncommitted work, each only on the file as it was when they were asked. */
	#allowed = new Map<number, Map<string, string>>(); #held?: { n: number; file: string; text: string };
	/** The browser tab in use. Handles only mean something in the tab they came from, so each edit remembers its own. */
	tab = ""; #tabs = new Map<number, string>();
	#outline = ""; #url = ""; #tokens = ""; #extra = new Map<string, string>();
	#asks = new Map<number, (r: any) => void>(); #ask = 0; #queue: Promise<unknown> = Promise.resolve();
	#changes = new Map<number, Change[]>();

	constructor(readonly site: Site, readonly dir: string) {}

	get folder() { return this.site.root; }
	get key() { return `site ${this.site.id}`; }

	async load(): Promise<Doc> {
		if (this.site.page) await (this.#remote = new Remote(this.site.root, this.site.page)).load();
		this.#project = await Project.open(this.site.root, this.#remote);
		this.#tw = Tailwind.open(this.#project).catch(() => undefined);
		await mkdir(this.#store, { recursive: true });
		for (const f of await readdir(this.#store)) { const e = await Bun.file(join(this.#store, f)).json().catch(() => undefined); if (e?.steps?.length) this.#journal.push({ ...e, landed: true }); }
		this.#journal.sort((a, b) => a.n - b.n);
		await this.#readTokens();
		return this.#doc(this.#journal);
	}
	get #store() { return join(home(this.dir, this.site), "edits"); }
	#doc(entries: Entry[]): Doc { return { title: this.site.name, fonts: [], css: "", body: "", tweaks: [], edits: entries.map(({ n, ops }) => ({ n, ops })) }; }
	past(): Past[] { return this.#journal.map((e, i) => ({ n: e.n, heard: e.heard, changes: e.changes, before: this.#doc(this.#journal.slice(0, i)), after: this.#doc(this.#journal.slice(0, i + 1)) })); }

	apply(doc: Doc, ops: Op[], prefix: string, changes: Change[] = []): Doc {
		const n = +prefix, use = ops.filter(o => !/^(page|font|title|tweak)$/.test(o.t)).map(o => o.t === "insert" || o.t === "replace" ? { ...o, html: o.html.replace(/<script[^]*?(<\/script>|$)/gi, "").replace(/\son\w+\s*=\s*("[^"]*"|'[^']*')/gi, "") } : o);
		if (!use.length) return doc;
		if (!this.#tabs.has(n)) this.bind(n, undefined, n - 1e6); // an option being tried is numbered after its question
		const list = this.#changes.get(n), made: Change[] = [];
		for (const o of use) {
			if (o.t === "style") for (const [prop, to] of safeDecls(o.css)) made.push({ target: `@${o.id}`, prop: (o.state ? o.state + " " : "") + prop, to, ...(o.only && { only: true }) });
			else if (o.t === "css") for (const m of o.css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) for (const [prop, to] of safeDecls(m[2])) made.push({ target: m[1].trim(), prop, to });
			else if (o.t === "text") made.push({ target: `@${o.id}`, prop: "text", to: o.text });
			else if (o.t === "attr") made.push({ target: `@${o.id}`, prop: o.name, to: o.value ?? undefined });
			else if (o.t === "code") made.push({ target: `@${o.id}`, prop: "code", to: o.brief });
			else if (o.t === "move") made.push({ target: `@${o.id}`, prop: "moved", to: `${o.pos} @${o.ref}` });
			else if ("id" in o) made.push({ target: `@${o.id}`, prop: o.t === "insert" || o.t === "copy" ? "added" : o.t === "remove" ? "removed" : "replaced" });
		}
		made.forEach((c, i) => { const known = list?.[i]; if (known?.prop === c.prop) Object.assign(c, { from: known.from, reach: known.reach }); });
		this.#changes.set(n, made);
		if (this.#changes.size > KEEP) this.#changes.delete(this.#changes.keys().next().value!);
		changes.push(...made);
		this.#styleNew(use);
		return { ...doc, edits: [...(doc.edits ?? []).filter(e => e.n !== n), { n, ops: use }] };
	}
	bind(n: number, tab?: string, like = n) {
		this.#tabs.set(n, tab ?? this.#tabs.get(like) ?? this.tab);
		if (this.#tabs.size > KEEP) this.#tabs.delete(this.#tabs.keys().next().value!);
	}
	async media(m: Ready) {
		if (this.#remote) throw new Error("a page on the shared pages server can't hold photos yet.");
		return putMedia(this.site.root, m);
	}
	view(doc: Doc) {
		const edits = (doc.edits ?? []).filter(e => !this.#stopped.has(e.n) || this.#journal.some(j => j.n === e.n && j.steps.length)).slice(-60).map(e => { const j = this.#journal.find(j => j.n === e.n); return { ...e, saved: !!j?.steps.length, landed: !!j?.landed, tab: this.#tabs.get(e.n) }; });
		return { site: this.site.name, edits, extra: [...this.#extra.values()].join("\n") };
	}
	/** Classes in new markup may not exist in the page's stylesheet yet. Have the project's Tailwind make them for the preview. */
	#styleNew(ops: Op[]) {
		for (const o of ops) if (o.t === "insert" || o.t === "replace") {
			const cls = [...new Set([...o.html.matchAll(/class="([^"]*)"/g)].flatMap(m => m[1].split(/\s+/)))].filter(Boolean), key = cls.join(" ");
			if (!key || this.#extra.has(key)) continue;
			this.#extra.set(key, "");
			if (this.#extra.size > 40) this.#extra.delete(this.#extra.keys().next().value!);
			void this.#tw?.then(tw => tw?.css(cls)).then(css => { if (css) { this.#extra.set(key, css); this.host?.paint(); } });
		}
	}
	describe(_doc?: Doc, hostOnly = false) {
		const url = hostOnly ? URL.parse(this.#url)?.host : this.#url;
		return `SITE "${this.site.name}", open at ${url || "an unknown page"}. It's a real project, live in their browser.\n${this.#tokens ? `TOKENS (design tokens the project defines)\n${this.#tokens}\n` : ""}PAGE (what's on it now. @id is an element's handle, "xN" means N elements share that code)\n${this.#outline || "The page hasn't loaded yet."}`;
	}
	async #readTokens() {
		const d = new Draft(this.#project), out = new Map<string, string>();
		for (const file of await styleFiles(d)) for (const s of sheets(file, (await d.text(file)) ?? "")) for (const t of tokens(parse(s.text) ?? parse("")!)) if (!out.has(t.decl.prop) && out.size < 110) out.set(t.decl.prop, t.decl.value.slice(0, 60));
		this.#tokens = [...out].map(([k, v]) => `${k}: ${v}`).join("; ");
	}

	// ---- talking to the page
	receive(m: any) {
		if (m.type === "outline") { this.#outline = String(m.text).slice(0, 60_000).replace(/(?<= href=")[^"\n]{80}(?=")/g, cutShort); this.#url = String(m.url).slice(0, 300); }
		else if (m.type === "reply") { this.#asks.get(m.ask)?.(m); this.#asks.delete(m.ask); }
		else if (m.type === "landed") { const e = this.#journal.find(e => e.n === m.n); if (e && !e.landed && !this.#stopped.has(e.n)) { e.landed = true; void this.#keep(e); this.host?.send({ type: "site", n: e.n, state: "landed", ms: m.ms }); this.host?.paint(); } }
		else if (m.type === "broke") void this.#enqueue(() => this.#broke(String(m.what).slice(0, 600)));
		else if (m.type === "missed") void this.#enqueue(() => this.#missed(+m.n, String(m.what).slice(0, 600)));
	}
	#query(m: object, ms = 4000, tab = this.tab, signal?: AbortSignal): Promise<any> {
		const ask = ++this.#ask;
		return new Promise(ok => {
			const finish = (r?: unknown) => {
				clearTimeout(timer); this.#asks.delete(ask); signal?.removeEventListener("abort", cancel); ok(r);
			};
			const cancel = () => finish(), timer = setTimeout(cancel, ms);
			this.#asks.set(ask, finish);
			signal?.addEventListener("abort", cancel, { once: true });
			this.host?.send({ type: "query", ask, tab, ...m });
		});
	}
	async shot() {
		const r = await this.#query({ what: "shot" });
		if (!/^data:image\/(jpeg|png);base64,/.test(r?.image ?? "")) throw new Error("the browser didn't give a screenshot");
		return r.image as string;
	}
	async locate(id: string): Promise<Place | undefined> {
		const f: Fact | undefined = (await this.#query({ what: "where", id }))?.el;
		if (!f) return;
		const at = await find(new Draft(this.#project), f), component = f.chain.find(c => c.name)?.name;
		if (at) return { file: at.file, line: at.el.line, column: at.el.col, component };
		for (const c of f.chain) { const p = await spotIn(this.#project, c); if (p) return { file: p.file, line: p.line ?? 1, column: p.col, component: c.name }; }
	}

	// ---- the project's files
	stopMac(ids: ReadonlySet<number>) {
		// Fence synchronously, ahead of both queues. If already inside
		// publication, drain that one file before reconciling history.
		for (const n of ids) {
			this.#stopped.add(n);
			// A queued replacement or undo must not remove a completed
			// file after the fence. A new explicit Undo can do so later.
			this.#wanted.add(n);
			this.#writing.get(n)?.abort(); this.#writing.delete(n);
			this.#allowed.delete(n);
			if (this.#held?.n === n) this.#held = undefined;
		}
		return this.#enqueue(async () => {
			const saved = new Set<number>();
			for (const entry of this.#journal) if (ids.has(entry.n) && entry.steps.length) {
				entry.landed = true; saved.add(entry.n);
			}
			this.#journal = this.#journal.filter(e => !ids.has(e.n) || saved.has(e.n));
			for (const n of ids) if (!saved.has(n)) this.#wanted.delete(n);
			return saved;
		});
	}
	/** Called the moment the wanted document changes, so work on something already undone stops. */
	expect(doc: Doc) {
		this.#wanted = new Set(doc.edits?.map(e => e.n));
		for (const [n, stop] of this.#writing) if (!this.#wanted.has(n)) { stop.abort(); this.#writing.delete(n); } // wanted again later, it starts afresh
	}
	#enqueue<T>(f: () => Promise<T>): Promise<T> {
		const p = this.#queue.then(f);
		this.#queue = p.catch(e => { if (e.name !== "AbortError") console.warn("site:", (e as Error).name); });
		return p;
	}
	save(doc: Doc, heard: string) { return this.#enqueue(() => this.#sync(doc, heard)); }
	async #sync(doc: Doc, heard: string) {
		const want = new Map((doc.edits ?? []).map(e => [e.n, e])), problems: string[] = [];
		const attempt = async (f: () => Promise<void>) => { try { await f(); } catch (e) { if ((e as Error).name !== "AbortError") problems.push((e as Error).message); } };
		for (const e of [...this.#journal].reverse()) if (!want.has(e.n) && !this.#wanted.has(e.n)) await attempt(() => this.#undo(e));
		for (const e of want.values()) if (!this.#stopped.has(e.n) && this.#wanted.has(e.n) && !this.#journal.some(j => j.n === e.n) && !this.#writing.has(e.n)) await attempt(() => this.#shelf.has(e.n) ? this.#redo(e, heard) : this.#write(e, heard));
		void this.#readTokens().catch(() => {}); // a file can go while it's being read
		if (problems.length) throw new Error(problems.join(" "));
	}

	/**
	 * Quick edits are written here and now. Ones Astra has to write carry on by themselves, so the next request never waits
	 * for this one. Whatever changed in the files meanwhile is merged when it lands.
	 */
	async #write(edit: Edit, heard: string, broken = "") {
		if (this.#stopped.has(edit.n)) return;
		const entry: Entry = { n: edit.n, heard, ops: edit.ops, steps: [], changes: this.#changes.get(edit.n) ?? [], ...(broken && { tries: 1 }), ...(this.host?.publish?.(edit.n) && { once: true }) }, note = broken && `Your last edit for this didn't compile and was taken out. The dev server said: ${broken}`, stop = new AbortController(), t0 = performance.now();
		this.#shelf.delete(edit.n);
		this.#writing.set(edit.n, stop);
		const fail = (e: Error) => {
			if (stop.signal.aborted) return;
			this.#writing.delete(edit.n);
			entry.why = e.message;
			console.warn("site: not saved", edit.n, process.env.RIFF_DEBUG ? e.message : e.name); // the reason can quote his code
			if (!this.#journal.includes(entry)) this.#journal.push(entry); // remembered as only on screen, so it isn't tried again on every save
			const held = this.#held?.n === entry.n ? this.#held.file : undefined;
			this.host?.send({ type: "site", n: entry.n, state: "unsaved", why: entry.why, held });
			// The card is the result for this edit. Don't also reject the
			// save or report a background writer failure while it waits.
			if (!held) throw e;
		};
		const finish = async (d: Draft, by: string) => {
			if (stop.signal.aborted) return;
			await this.#commit(entry, d, stop.signal);
			if (stop.signal.aborted) return;
			if (this.#writing.get(edit.n) === stop) this.#writing.delete(edit.n);
			this.#done(entry, performance.now() - t0, by);
		};
		let known: OpFact[] | undefined;
		const plan = async () => {
			stop.signal.throwIfAborted();
			const facts: OpFact[] | undefined = known ?? (await this.#query({ what: "facts", n: edit.n, ops: edit.ops }, 4000, this.#tabs.get(edit.n), stop.signal))?.facts;
			stop.signal.throwIfAborted();
			if (!facts) throw new Error("The page didn't answer, so I can't tell which code this is.");
			const after = facts.find(f => f.after !== undefined && f.after !== edit.n)?.after;
			if (after === undefined) known = facts; // still true after a reload, when the page can't say any more
			entry.facts = facts;
			this.#learn(entry, facts);
			const d = new Draft(this.#project), todo: Todo[] = [];
			for (const [i, op] of (await this.#dress(edit.ops)).entries()) {
				if (!op) continue;
				const mark = d.mark(), fact = facts[i] ?? { n: 0 };
				const same = () => /^(style|css)$/.test(op.t) || (op.t === "text" && op.text === fact.from) || (op.t === "attr" && (op.value ?? "") === fact.from) || d.changes().some(c => c.after !== (mark.get(c.file) ?? c.before));
				// Found the place but changed nothing there: that isn't done, whatever it says.
				if (broken || !await this.#byCode(d, op, fact).catch(e => { console.warn("site:", op.t, e.name); return false; }) || !same()) { d.reset(mark); todo.push({ op, fact }); }
			}
			stop.signal.throwIfAborted();
			return { d, todo, after };
		};
		const older = () => [...this.#writing.keys()].some(n => n < edit.n), turn = async (busy: () => boolean) => { for (let i = 0; busy() && i < 600 && !stop.signal.aborted; i++) await Bun.sleep(100); };
		/** A page that was reloading, a file someone else was writing, a dropped connection: none of those are his to deal with. */
		const again = async (e: Error, tries: number) => {
			if (stop.signal.aborted || tries > 2 || this.#held?.n === edit.n || e instanceof LimitError || e instanceof Refused) return false;
			if (e instanceof Cannot && (tries || !older())) return false; // it may only be missing what the change before it is still writing
			console.warn("site: trying again", edit.n, process.env.RIFF_DEBUG ? e.message : e.name);
			await turn(older);
			await Bun.sleep([100, 1500, 5000][tries]);
			return !stop.signal.aborted;
		};
		/** What he has asked for since and is already in the code. This one mustn't put it back. */
		const since = () => { const l = this.#journal.filter(e => e.n > edit.n && e.steps.length); return l.length ? `He asked for these after this one, and FILES already have them. Where they disagree with this one, theirs stays:\n${l.map(e => `- ${e.heard}`).join("\n")}` : ""; };
		const work = async (first?: Awaited<ReturnType<typeof plan>>, failed?: Error) => {
			// "No, make it 30" goes to the same lines as what it corrects. Written side by side, one of them is always thrown away.
			const ahead = () => [...this.#broad].some(n => n < edit.n && this.#writing.has(n));
			if (edit.ops.some(o => o.t === "code")) { this.#broad.add(edit.n); if (ahead()) { await turn(ahead); first = undefined; } }
			for (let tries = 0; ; ) {
				if (failed && !await again(failed, tries++)) throw failed;
				try {
					let p = first ?? await plan(); first = undefined;
					if (p.after !== undefined) { // it changes something that was only just added: wait until that's in the code
						for (let i = 0; i < 40 && !stop.signal.aborted && !this.#journal.find(e => e.n === p.after)?.landed; i++) await Bun.sleep(250);
						p = await plan();
					}
					entry.left = p.todo.length ? await write(p.d, heard, p.todo, [note, since()].filter(Boolean).join("\n"), stop.signal) : undefined;
					return await this.#enqueue(() => finish(p.d, p.todo.length ? "astra" : "code"));
				} catch (e) { failed = e as Error; }
			}
		};
		const later = async (work: () => Promise<void>) => { try { await work(); } catch (e) { try { fail(e as Error); } catch { if (!stop.signal.aborted) this.host?.send({ type: "saved", ok: false, why: (e as Error).message }); } } };
		let p: Awaited<ReturnType<typeof plan>> | undefined;
		try {
			p = await plan();
			if (p.after === undefined && !p.todo.length) return await finish(p.d, "code");
		} catch (e) {
			if (stop.signal.aborted) return;
			if (this.#held?.n === edit.n || e instanceof Refused) return fail(e as Error);
			return void later(() => work(undefined, e as Error));
		}
		void later(() => work(p));
	}
	/** New markup and the styles written for it in the same breath belong together: as utility classes when the project uses them. */
	async #dress(ops: Op[]): Promise<(Op | undefined)[]> {
		const tw = await this.#tw, out: (Op | undefined)[] = [...ops], prefix: Record<string, string> = { "": "", ":hover": "hover:", ":focus": "focus:", ":focus-visible": "focus-visible:", ":active": "active:" };
		for (const [i, op] of ops.entries()) if (tw && op.t === "style" && op.id.startsWith(".") && prefix[op.state ?? ""] !== undefined) {
			const name = op.id.slice(1), at = out.findIndex(o => (o?.t === "insert" || o?.t === "replace") && new RegExp(`class="[^"]*(?<![\\w-])${name}(?![\\w-])`).test(o.html));
			const got = at < 0 ? null : await tw.swap([], prefix[op.state ?? ""], declsOf(op.css));
			if (!got) continue;
			const into = out[at] as Op & { t: "insert" };
			out[at] = { ...into, html: into.html.replace(/class="([^"]*)"/g, (all, c: string) => c.split(/\s+/).includes(name) ? `class="${c} ${got.add.join(" ")}"` : all) };
			out[i] = undefined;
		}
		return out;
	}
	async #byCode(d: Draft, op: Op, o: OpFact): Promise<boolean> {
		if (op.t === "style" && op.id.startsWith(".")) return newRule(d, op.id + (op.state ?? ""), declsOf(op.css), o.el?.parent?.cls ?? "", o.el?.parent && (await find(d, { ...o.el.parent }))?.file);
		if (op.t === "style") return style(d, await this.#tw, op, o);
		if (op.t === "text") return op.text === o.from || wording(d, op, o);
		if (op.t === "attr") return attr(d, op, o);
		if (op.t === "remove") return remove(d, o);
		if (op.t === "move") return move(d, op, o);
		if (op.t === "copy") return copy(d, op, o);
		if (op.t === "insert") return insert(d, op, o);
		if (op.t === "replace") return replace(d, op, o);
		if (op.t !== "css") return false;
		const root = parse(op.css);
		if (!root?.nodes.length) return false;
		for (const node of root.nodes) {
			const media = node.type === "atrule" && node.name === "media" ? node : undefined;
			for (const r of media ? media.nodes ?? [] : [node]) {
				if (r.type !== "rule") return false;
				const decls = declsOf(r.nodes.map(String).join(";"));
				if (/^(:root|html)$/.test(r.selector) && !media && decls.every(([p]) => p.startsWith("--"))) { for (const [p, v] of decls) if (!await token(d, p, v, o)) return false; }
				else if (!await rule(d, { selector: r.selector, media: media?.params ?? "" }, decls)) return false;
			}
		}
		return true;
	}

	/** Write everything or nothing, on top of whatever has changed in the files since they were read. */
	async #commit(entry: Entry, d: Draft, signal: AbortSignal, redo = false) {
		for (let again = 0; ; again++) {
			signal.throwIfAborted();
			const all: Step[] = [];
			for (const c of d.changes()) {
				const now = await this.#project.read(c.file), after = now && await this.#project.merge(now.text, c.before, c.after);
				if (!now || after === undefined) throw new Error(`Someone else is changing the same lines of ${c.file}.`);
				if (after === now.text) continue;
				if (broken(c.file, after, now.text)) throw new Error(`That would break ${c.file}.`);
				const { old, added } = await changed(now.text, after);
				if (this.#allowed.get(entry.n)?.get(c.file) !== now.text) {
					const ours = new Set(this.#journal.flatMap(e => e.steps.filter(s => s.file === c.file).flatMap(s => s.added ?? []))), theirs = await this.#project.uncommitted(c.file, ours);
					signal.throwIfAborted();
					if (theirs.all || old.some(l => theirs.lines.has(l))) { this.#held = { n: entry.n, file: c.file, text: now.text }; throw new Error(`${c.file} has changes there that aren't committed yet. Say “go ahead” to edit them anyway.`); }
				}
				all.push({ file: c.file, before: now.text, after, added });
			}
			// On disk before the files change, so a crash can't leave an edit nobody can undo.
			signal.throwIfAborted();
			const no = all.length && !redo ? await this.host?.publish?.(entry.n)?.() : undefined;
			signal.throwIfAborted();
			if (no) throw new Refused(no);
			await this.#keep({ ...entry, steps: [...entry.steps, ...all] });
			const done: Step[] = [];
			try {
				for (const s of all) {
					signal.throwIfAborted();
					if (!await this.#project.write(s.file, s.before, s.after, signal)) break;
					done.push(s);
				}
				signal.throwIfAborted();
				if (done.length === all.length) { entry.steps.push(...all); entry.at = Date.now(); break; }
				while (done.length) {
					const s = done.at(-1)!;
					if (!await this.#project.write(s.file, s.after, s.before, signal)) throw Error("The file changed before rollback.");
					done.pop();
				}
			} catch (error) {
				// Do not start a rollback after Stop. Journal just the files
				// that actually crossed the boundary, so Undo still works.
				entry.steps.push(...done);
				if (entry.steps.length && !this.#journal.includes(entry)) this.#journal.push(entry);
				if (entry.steps.length) await this.#keep(entry); else await this.#forget(entry);
				throw error;
			}
			if (entry.steps.length) await this.#keep(entry); else await this.#forget(entry);
			if (again > 3) throw new Error("The file keeps changing underneath.");
		}
		this.#allowed.delete(entry.n);
		if (!this.#journal.includes(entry)) { this.#journal.push(entry); this.#journal.sort((a, b) => a.n - b.n); }
		for (const old of this.#journal.slice(0, -KEEP)) await this.#forget(old);
	}
	#done(e: Entry, ms: number, by: string) {
		const files = [...new Set(e.steps.map(s => s.file))];
		e.by = by;
		if (!files.length) e.landed = true;
		console.log(JSON.stringify({ saved: e.n, files, ms: Math.round(ms), by, used: limits.used }));
		this.host?.send({ type: "site", n: e.n, state: "saved", files, ms: Math.round(ms), by, reach: Math.max(0, ...e.changes.map(c => c.reach ?? 0)), shared: e.facts?.find(f => f.shared)?.shared, left: e.left });
		this.host?.paint();
		this.host?.history();
	}
	async #undo(e: Entry, repair = false) {
		const stop = new AbortController(), undone: Step[] = [];
		this.#writing.get(e.n)?.abort();
		this.#writing.set(e.n, stop);
		try {
			await this.#reverse(e, undone, stop.signal);
			if (!repair && !stop.signal.aborted) this.#stopped.delete(e.n);
		} catch (error) {
			if (stop.signal.aborted && undone.length) {
				e.steps = e.steps.filter(s => !undone.includes(s));
				if (e.steps.length) await this.#keep(e); else await this.#forget(e);
			}
			throw error;
		} finally { if (this.#writing.get(e.n) === stop) this.#writing.delete(e.n); }
	}
	async #reverse(e: Entry, undone: Step[], signal: AbortSignal) {
		if (this.#held?.n === e.n) this.#held = undefined;
		for (const s of [...e.steps].reverse()) for (let i = 0; ; i++) {
			const now = await this.#project.read(s.file), back = now && await this.#project.merge(now.text, s.after, s.before);
			signal.throwIfAborted();
			if (!now || back === undefined || i > 3 || broken(s.file, back, now.text)) {
				for (const u of undone.reverse()) { const cur = await this.#project.read(u.file), f = cur && await this.#project.merge(cur.text, u.before, u.after); if (cur && f) await this.#project.write(u.file, cur.text, f, signal); }
				this.#journal = this.#journal.filter(x => x !== e);
				await this.#forget(e);
				this.host?.send({ type: "site", n: e.n, state: "stuck" });
				throw new Error(`Couldn't undo: someone has changed the same lines of ${s.file} since. It's still in the code.`);
			}
			if (await this.#project.write(s.file, now.text, back, signal)) { undone.push(s); break; }
		}
		this.#journal = this.#journal.filter(x => x !== e);
		if (e.steps.length) this.#shelf.set(e.n, e);
		await this.#forget(e);
		this.host?.send({ type: "site", n: e.n, state: "undone" });
	}
	async #redo(edit: Edit, heard: string) {
		const e = this.#shelf.get(edit.n)!, d = new Draft(this.#project);
		for (const s of e.steps) {
			const now = await d.text(s.file), next = now === undefined ? undefined : await this.#project.merge(now, s.before, s.after);
			if (next === undefined) return this.#write(edit, heard);
			d.set(s.file, next);
		}
		this.#shelf.delete(edit.n);
		const again: Entry = { ...e, steps: [], landed: false };
		if (this.#stopped.has(e.n)) return;
		const stop = new AbortController();
		this.#writing.set(e.n, stop);
		try {
			await this.#commit(again, d, stop.signal, true);
			if (!stop.signal.aborted) this.#done(again, 0, "redo");
		} finally { this.#writing.delete(e.n); }
	}
	/** The site stopped compiling right after an edit of ours. That stops everything, so take the edit out at once, then try again. */
	async #broke(what: string) {
		const e = this.#journal.findLast(e => e.steps.length && Date.now() - (e.at ?? 0) < 8000 && (!what.startsWith("while running") || e.by === "astra"));
		if (!e || this.#stopped.has(e.n)) return; // someone else's mistake or already stopped
		console.warn("site: broke", e.n); // the reason quotes the page or his code
		if (e.once) { if (!e.why) { e.why = what; this.host?.send({ type: "problem", text: `The last change may have broken the page: ${what.slice(0, 120)}` }); this.host?.send({ type: "site", n: e.n, state: "broke" }); } return; }
		await this.#undo(e, true);
		if (this.#stopped.has(e.n)) return;
		this.#shelf.delete(e.n);
		if (!this.#wanted.has(e.n)) return;
		if (e.tries) { this.#journal.push({ ...e, steps: [], why: what }); this.host?.send({ type: "site", n: e.n, state: "unsaved", why: what }); this.host?.send({ type: "problem", text: `That edit broke the page twice, so it’s only on screen: ${what.slice(0, 120)}` }); return; }
		this.host?.send({ type: "site", n: e.n, state: "fixing" });
		await this.#write({ n: e.n, ops: e.ops }, e.heard, what);
	}
	/** The site reloaded with our edit and doesn't look like the preview did. Fix it once, then say so. */
	async #missed(n: number, what: string) {
		const e = this.#journal.find(e => e.n === n);
		if (!e || this.#writing.has(n) || this.#stopped.has(n) || e.landed || !e.steps.length || !this.#wanted.has(n)) return;
		console.warn("site: missed", n);
		if (!e.tries && !e.once) {
			e.tries = 1;
			this.host?.send({ type: "site", n, state: "fixing" });
			const d = new Draft(this.#project), stop = new AbortController();
			this.#writing.set(n, stop);
			void (async () => {
				await write(d, e.heard, e.ops.map((op, i) => ({ op, fact: e.facts?.[i] ?? { n: 0 } })), `The code was already edited for this (FILES show it now), but the page isn't right: ${what}. Correct the code.`, stop.signal);
				await this.#enqueue(async () => { if (!stop.signal.aborted && this.#wanted.has(n)) { await this.#commit(e, d, stop.signal); if (!stop.signal.aborted) this.#done(e, 0, "astra, again"); } });
			})().catch(async err => { if (!stop.signal.aborted) { console.warn("site: fixing", n, (err as Error).name); await this.#giveUp(e, what); } }).finally(() => { if (this.#writing.get(n) === stop) this.#writing.delete(n); });
			return;
		}
		await this.#giveUp(e, what);
	}
	async #giveUp(e: Entry, what: string) {
		e.landed = true;
		await this.#keep(e);
		this.host?.send({ type: "problem", text: `Saved in ${[...new Set(e.steps.map(s => s.file))].join(", ")}, but the page doesn't match: ${what}` });
		this.host?.send({ type: "site", n: e.n, state: "differs", what });
		this.host?.paint();
	}
	/** They said to go ahead and edit lines that are someone's uncommitted work. */
	get held() { return this.#held; }
	allow(which: unknown) {
		const h = this.#held;
		if (!h || (which !== h && which !== h.n)) return;
		this.#held = undefined;
		this.#allowed.set(h.n, new Map(this.#allowed.get(h.n)).set(h.file, h.text));
		this.#journal = this.#journal.filter(e => !(e.n === h.n && !e.steps.length));
		this.host?.save();
	}
	/** Old values and how many places a change reaches, for the history and for Astra's memory. */
	#learn(e: Entry, facts: OpFact[]) {
		let i = 0;
		for (const [k, op] of e.ops.entries()) {
			const o = facts[k], count = op.t === "style" ? safeDecls(op.css).length : op.t === "css" ? 0 : 1;
			if (op.t === "css") { i += [...op.css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].reduce((n, m) => n + safeDecls(m[2]).length, 0); continue; }
			let was: Record<string, string> = {};
			try { was = JSON.parse(o?.style?.from ?? "{}"); } catch { /* unknown */ }
			for (let j = 0; j < count; j++) { const c = e.changes[i++]; if (!c || !o) continue; c.from = op.t === "style" ? was[c.prop.replace(/^:\S+ /, "")] ?? c.from : o.from?.slice(0, 80) ?? c.from; if (o.n > 1 && /^(style|attr)$/.test(op.t) && !(op.t === "style" && op.only)) c.reach = o.n; }
		}
	}
	async #keep(e: Entry) { const { facts, ...keep } = e; await Bun.write(join(this.#store, `${e.n}.json`), JSON.stringify(keep)); }
	async #forget(e: Entry) { await rm(join(this.#store, `${e.n}.json`), { force: true }); }
	close() { void this.#tw?.then(t => t?.close()); }
	/** Nobody has had it open for a while. Lets go of the project's Tailwind once the last edit is saved. */
	rest() { void this.#enqueue(async () => { if (this.#writing.size) return; this.close(); this.#tw = undefined; }); }
	wake() { if (this.#remote && this.#project) void this.#enqueue(() => this.#remote!.load()); if (this.#project) this.#tw ??= Tailwind.open(this.#project).catch(() => undefined); }
}
function safeDecls(css: string): [string, string][] { try { return declsOf(css); } catch { return []; } }
