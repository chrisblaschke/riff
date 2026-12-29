// What can be done right now in every open app and web page: menus, controls, closed dropdowns, commands. His Mac and Chrome read it from the
// running thing and send what changes (mac/Sources/Control/Live.swift, client/extension/list.ts). It's kept only in memory, and only while Riff listens.
// `resolve` is the one place that turns his words into one of these, both for doing it and for showing him where it is.
import type { App } from "./apps.ts";
import type { Step, View } from "./plan.ts";

/** What it would do: only show or open something, change something he can change back, something lasting, or nobody can tell. */
export type Effect = "opens" | "reversible" | "commits" | "unknown";
export type Entry = {
	name: string; kind: "menu" | "control" | "choice" | "command" | "page" | "text";
	/** Role, for a control. */ role?: string;
	/** What it sits in: a menu path, a toolbar, the dropdown it's a choice of. */ in: string;
	app: string; pid?: number; window?: number; title?: string;
	effect: Effect; off?: boolean; on?: boolean; open?: boolean; keys?: string; detail?: string;
	/** Where the name came from, when it isn't plainly its name. */ from?: string;
	/** How to do it. */ step: Step;
	/** Its choices can only be read by opening it. */ unread?: boolean;
	/** In the tab he has in front, or for a Mac app decided when asked. */ front?: boolean;
	/** For matching. */ key: string; words: Set<string>; about: Set<string>;
};
type Part = Record<string, any>;

// ---- words
const SMALL = new Set("a an the of and to in on for with my our your is it its this that at from by as or i we me you please button menu item link tab option thing where how do does can could would show open click press hit tap choose select pick go switch turn make get let want need there here".split(" "));
/** Different words for one thing that apps settle on differently. General words only, never an app's own. */
const ALIKE = ["settings preferences options configuration config", "trash delete remove bin erase", "bigger larger increase enlarge zoom", "smaller decrease shrink zoom", "back previous earlier", "forward next later",
	"find search look lookup", "new create add compose start", "hide collapse", "expand unfold", "copy duplicate clone", "fullscreen maximize", "mute silence unmute", "refresh reload update", "picture image photo", "rename retitle",
	"close dismiss", "sidebar panel pane navigator", "profile account", "help support", "history recent recents", "bookmark favorite star", "side btw aside", "fork branch split", "clear reset", "share send", "dark light appearance theme", "archive settle"]
	.reduce((m, l) => { const all = l.split(" "); for (const w of all) m.set(w, new Set([...m.get(w) ?? [], ...all])); return m; }, new Map<string, Set<string>>());
const plain = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/['’]/g, "").replace(/&/g, " and ").replace(/[^\p{L}\p{N}+#%]+/gu, " ").trim();
const words = (s: string) => plain(s.replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")).split(" ").filter(Boolean);
const stem = (w: string) => w.length > 3 ? w.replace(/(?:ies|y)$/, "i").replace(/(?:ing|ed|es|s|e)$/, "") : w;
/** A name without what's only there to be seen: a shortcut, a count, three dots. */
/** And without the small words people put in: "hide the sidebar". */
const bare = (s: string) => shown(s).replace(/(?<=\S )(?:the|a|an|my) (?=\S)/g, "");
const shown = (s: string) => plain(s.replace(/\s*[([][^)\]]*[)\]]\s*$/, "").replace(/(?:…|\.\.\.)$/, "")) || plain(s);

// ---- what it does
export const lasting = /\bclick to confirm\b|\b(?:purg|permanent|undone|irreversibl|destroy|trash|truncat|prun|revok)\w*|\b(?:can.?t|cannot) (?:be )?und|\b(?:delet|remov|eras|wip|clear|clean|discard|drop(?![ -]?down)|overwrit|replac|reset|kill|send|sent|post|publish|deploy|push|merg|buy|pay|order|book|cancel|uninstall|format|shar|ship|releas|submit|transfer|migrat)\w*/i;
/** What he still wants to be asked about when he has said to ask less: what nobody can take back. */
export const forGood = /\bclick to confirm\b|\b(?:purg|permanent|undone|irreversibl|destroy|eras|wip(?:e|ing)|delet|discard|overwrit|publish|tweet|deploy|buy|bought|purchas|pay|donat|subscrib|withdraw)\w*|\bcheck ?out\b|\btransfer (?:the )?(?:money|funds)\b|\b(?:order|book) (?:it |them |this )?now\b|\bclose (?:your |the |my )?account\b|\b(?:can.?t|cannot) (?:be )?und|\b(?:place|submit) (?:an |the )?order|\b(?:go(?:es)?|push (?:it )?) ?live\b|\bempt\w+ (?:the )?(?:trash|bin)\b|\bmake (?:it )?public\b|\bpost(?:s|ed|ing)? (?:it|this|that|to|on|the|your|a)\b/i;
/** Buttons that hand in what was typed. */
export const submits = /\b(?:submit|send|save|sign (?:up|in)|log in|register|apply|confirm|continue|next|done|ok|post|publish|order|book|pay|create|add)\b/i;
const ends = /\b(?:quit|exit|log ?(?:out|off)|sign (?:out|off)|sign ?out|shut ?down|restart|relaunch|leave|hang up|end|stop|force|empty|move|install|accept|agree|allow|approve|deny|reject|decline|block|report|call|dial|join|record|start|run|execute|import|export|print|invite|follow|unfollow|like|subscribe|unsubscribe|checkout|check out|purchase|donate|withdraw|upload|sync|archive|settle|close|reload|refresh|disconnect|forget|turn off|turn on)\b/i;
const moves = /^(?:(?:go )?(?:back|forward)|today|(?:next|previous) (?:page|tab|month|week|day|year|slide|window|item|section)|zoom (?:in|out)|actual size|(?:show|hide|toggle|expand|collapse) .+|(?:enter|exit) full ?screen|expand|collapse|scroll .+|as (?:icons|list|columns|gallery)|(?:icon|list|column|gallery|month|week|day|year) view|full screen|show more|more|less)$/i;
const opens = /^(?:new (?:tab|window|private window|incognito window)|settings|preferences|options|help|search|find|about .+|open(?: .+)?|menu|more actions|more options|filter|sort)$/i;
/** General words and roles, not a list of apps. When in doubt it's unknown, and then a model decides, or asks him. */
export function effect(name: string, kind: Entry["kind"], role = "", place = ""): Effect {
	const n = bare(name), dots = /(?:…|\.\.\.)$/.test(name.trim());
	if (moves.test(n) && !lasting.test(n.replace(/^(?:show|hide|toggle|expand|collapse)\b/, ""))) return "reversible";
	if (lasting.test(name)) return dots && kind === "menu" ? "unknown" : "commits";
	if (submits.test(name)) return "commits";
	if (ends.test(name)) return "unknown";
	if (/^(?:PopUpButton|MenuButton)$/.test(role) || kind === "menu" && dots) return "opens";
	if (opens.test(n) || role === "Link") return "opens";
	if (/^(?:RadioButton|Tab|DisclosureTriangle|TextField|TextArea|SearchField|ComboBox)$/.test(role)) return "reversible";
	if (kind === "menu" && /^(?:View|Go|Window|History|Bookmarks)$/.test(place)) return "reversible";
	return "unknown";
}

const make = (e: Omit<Entry, "key" | "words" | "about" | "effect"> & { effect?: Effect }, about = ""): Entry => ({
	...e, effect: e.effect ?? effect(e.name, e.kind, e.role, e.in), key: bare(e.name), words: new Set(words(e.name)), about: new Set(words(`${about} ${e.detail ?? ""} ${e.in} ${e.app}`)),
});

/** One app's menus, one window or one page as entries. */
function read(key: string, p: Part): Entry[] {
	const kind = key.split(" ")[0], app = String(p.app ?? ""), at = { app, pid: p.pid, ...(p.window && { window: p.window, title: p.title }) }, out: Entry[] = [];
	if (kind === "menu") for (const i of p.items ?? []) if (Array.isArray(i.p) && i.p.length > 1)
		out.push(make({ ...at, kind: "menu", name: i.p.at(-1), in: i.p.slice(0, -1).join(" > "), off: i.off, on: i.on, keys: i.k, step: { act: "menu", path: i.p, app } }));
	if (kind === "window") for (const c of p.controls ?? []) {
		const name = c.n || c.v || "", opener = c.r === "PopUpButton" || c.r === "MenuButton" || c.r === "ComboBox";
		out.push(make({ ...at, kind: "control", name, role: c.r, in: c.in ?? "", off: c.off, on: c.sel || c.v === "1", open: c.open, from: c.n ? c.from : "its value", ...(c.v && c.n && c.v !== "1" && c.v !== "0" && { detail: c.v }),
			...(opener && !c.has && { unread: true }), step: { act: "click", on: c.id, window: p.window } }));
		for (const n of c.has ?? []) out.push(make({ ...at, kind: "choice", name: n, in: name, from: "seen open before", step: { act: "click", on: c.id, window: p.window } }));
	}
	if (kind === "text") for (const [t, x, y] of p.items ?? []) if (typeof t === "string" && t.trim())
		out.push(make({ ...at, kind: "text", name: t, in: "", from: "words in the picture", step: { act: "click", on: { picture: p.picture, x, y }, window: p.window } }));
	if (kind === "commands") for (const c of p.items ?? []) if (typeof c?.label === "string") {
		const fx = ({ open: "opens", send: "commits", destructive: "commits" } as Record<string, Effect>)[c.effect] ?? effect(c.label, "command");
		// Without the app's own list, a slash command is typed where he writes.
		out.push(make({ ...at, kind: "command", name: c.label, in: c.group ?? "", detail: [c.takesText && `takes text${c.takesText === "required" ? ", required" : ""}`, c.detail].filter(Boolean).join("; "), off: c.enabled === false, on: c.checked, keys: c.shortcut, effect: fx,
			step: p.source === "app" ? { act: "command", command: c.id, app } : { act: "type", text: c.label + " ", app }, ...(p.source !== "app" && { from: "the app's files" }) }, [c.keywords ?? []].flat().join(" ")));
	}
	if (kind === "page") for (const c of p.controls ?? []) out.push(make({ app, kind: c.of ? "choice" : "page", title: p.title, name: c.n, role: c.r, in: c.of ?? c.in ?? "", off: c.off, on: c.on, open: c.open, from: c.from, front: p.front, ...(c.range && { detail: `slider from ${c.range.join(" to ")}` }), ...(c.unread && { unread: true }), step: { act: "click", on: c.id } }, `${p.title ?? ""} ${p.path ?? ""}`));
	return out.filter(e => e.key);
}

export type Asked = { name: string; /** All of it, as "go to today" can be the name itself. */ whole?: string; app?: string; /** He wants to see where it is. */ show?: boolean; /** Without a verb, so it has to be a whole menu item, or a command such as "zoom in". */ bare?: boolean };
const POLITE = /^(?:(?:okay|ok|hey|now|and|then|please|riff|just|(?:can|could|would|will) you|go ahead and)[, ]+)+|[, ]+(?:please|for me|now|thanks|thank you)$/g;
const NOT = /\b(?:dont|do not|not|never|no|instead|actually|wait|cancel|or|and then|if|when|after|before|unless|until|why|what|who|should|would|did|was|he|she|they|said|says)\b/;
/** Only a whole, plain request. Anything with more to it is for the model. */
export function parse(said: string): Asked | undefined {
	let s = said.toLowerCase().replace(/['’]/g, "").replace(/[.!?…]+\s*$/, "").replace(/\s+/g, " ").trim();
	for (let was = ""; was !== s;) { was = s; s = s.replace(POLITE, "").trim(); }
	if (!s || s.length > 90 || /[.!?;:,]/.test(s) || NOT.test(s)) return;
	let app: string | undefined;
	const where = /^(?:(?:show me |tell me )?where(?:s| is| do i find| can i find| i find)?|point (?:to|at|out))(?: the)? (.+?)(?: is| are)?(?: at)?$/.exec(s);
	const verb = where ? undefined : /^(?:click|press|hit|tap|choose|select|pick|open|go to|go|switch to)(?: on)?(?: the| my)? (.+)$/.exec(s);
	let name = (where ?? verb)?.[1] ?? s;
	name = name.replace(/ in (?:the )?(\S.*?)(?: app| menu)?$/, (all, a) => { app = a; return ""; });
	const cut = name.replace(/ (?:button|menu item|menu|link|tab|icon|command|option)$/, "");
	if (!where && !verb && !/^\S+ \S/.test(s)) return;
	return { name: cut, whole: where || app ? undefined : s, app, ...(where && { show: true }), ...(!where && !verb && { bare: true }) };
}

export class List {
	#parts = new Map<string, { part: Part; entries: Entry[] }>();
	front = 0;
	/** Bumped with each change, so what was made from it can be kept. */ version = 0;
	/** From the Mac: everything, or the parts that changed. */
	take(m: { all?: boolean; front?: number; parts?: Record<string, Part | null> }) {
		if (m.all) for (const k of this.#parts.keys()) if (!k.startsWith("page ")) this.#parts.delete(k);
		if (typeof m.front === "number") this.front = m.front;
		for (const [k, p] of Object.entries(m.parts ?? {})) this.set(k, p);
	}
	/** Only a part that changed is worked out again. */
	set(key: string, part: Part | null) { this.version++; if (part && typeof part === "object") this.#parts.set(key, { part, entries: read(key, part) }); else this.#parts.delete(key); }
	part(key: string) { return this.#parts.get(key)?.part; }
	clear(kind?: string) { this.version++; for (const k of this.#parts.keys()) if (!kind || k.startsWith(kind)) this.#parts.delete(k); }
	get size() { return this.#parts.size; }
	*#all(): Generator<Entry> { for (const { entries } of this.#parts.values()) yield* entries; }
	/** What a control was called when it was listed, so the Mac can tell if it has become something else. Undefined if it isn't here. */
	label(id: string) { for (const { part } of this.#parts.values()) for (const c of part.controls ?? []) if (c.id === id) return String(c.n || ""); }
	/** The T3-style thread an app's commands are for. */
	thread(app?: string) { for (const [k, { part }] of this.#parts) if (k.startsWith("commands ") && part.app === app) return part.thread; }
	get frontApp() { return this.part("menu " + this.front)?.app as string | undefined; }

	/** In front of him: the front app's menus and commands, the front window, and the page in it. */
	#here(e: Entry, view?: View) { return e.front && e.app === this.frontApp || e.pid !== undefined && e.pid === this.front && (e.window === undefined || !view?.front?.window || e.window === view.front.window.id); }
	/** What the front window shows is in his Mac's own reading too. That's the better one, as it can be pointed at and approved. */
	#twice(e: Entry, own: Set<string>) { return (e.kind === "page" || e.kind === "choice" && !e.pid) && !!e.front && e.role !== "Slider" && own.has(e.key); }
	#own(view?: View) { const w = view?.front?.window?.id; return new Set((this.#parts.get("window " + w)?.entries ?? []).map(e => e.key)); }
	/** The one thing he means, when his words are all of its name and nothing else here has that name. Undefined when there's any doubt. */
	exact(said: string, view?: View, apps: App[] = []): { step?: Step; mark?: object; entry?: Entry } | undefined {
		const a = parse(said); if (!a) return;
		const scroll = /^scroll (up|down|left|right)( a little| a bit)?$/.exec(plain(said)); if (scroll) return;
		const named = a.app && plain(a.app), names = new Set([bare(a.name), ...(a.whole ? [bare(a.whole)] : [])]);
		const app = a.app ? apps.find(x => plain(x.name) === named) : undefined; if (a.app && !app) return;
		if (app && plain(app.name) !== plain(this.frontApp ?? "")) return;
		const w = view?.front?.window;
		const visible = w && this.part("window " + w.id);
		const own = this.#own(view), hits = [...this.#all()].filter(e => names.has(e.key) && this.#here(e, view) && e.kind !== "text" && !this.#twice(e, own));
		const live = hits.filter(e => !e.off && !(e.kind === "choice" && e.from));
		// "Open Notes": an app of that name, unless something here is called that too.
		const known = !a.show && !a.app && /^(?:\W*(?:okay|hey|please|now|can you|could you)\W+)*(?:open|switch to|go to)\b/i.test(said) ? apps.filter(x => plain(x.name) === plain(a.name)) : [];
		if (known.length) return known.length === 1 && !live.length ? { step: { act: /switch to/i.test(said) ? "switch" : "open", app: known[0].name, front: true } } : undefined;
		// The AX list and the display snapshot arrive separately. Never guess during a switch.
		if (!live.length || !Number.isInteger(w?.id) || !this.front || w.pid !== this.front) return;
		if (live.some(e => !e.pid || e.pid !== w.pid || e.kind === "control" && (
			!visible || visible.more || visible.hidden || e.window !== w.id || e.from === "its value" || e.from === "name in its code"
		))) return;
		// One command can be in a menu and on a button. That's still one thing, if both plainly say so.
		const [first] = live.toSorted((x, y) => +(x.kind !== "menu") - +(y.kind !== "menu"));
		const same = live.length === 1 || live.length === 2 && live[0].kind !== live[1].kind && live.every(e => /^(?:menu|control)$/.test(e.kind) && e.name.toLowerCase() === first.name.toLowerCase() && moves.test(e.key));
		if (!same || hits.length > live.length && live.length > 1) return;
		if (a.show) { const mark = this.mark(live.find(e => e.kind === "control") ?? first); return mark && { mark, entry: first }; }
		if (first.effect !== "opens" && first.effect !== "reversible" || first.kind === "command" && first.step.act !== "command") return;
		if (a.bare && !(moves.test(first.key) || first.kind === "menu" && first.effect === "opens")) return;
		return { step: { ...first.step, focusPid: w.pid, focusWindow: w.id }, entry: first };
	}
	/** How to circle it on his screen, starting with what he has to open first. */
	mark(e: Entry): object | undefined {
		if (e.kind === "menu") return { shape: "circle", on: { menu: e.step.path, app: e.app }, color: "red" };
		if (typeof e.step.on !== "string" || !e.step.on.startsWith("k")) return e.kind === "text" ? { shape: "circle", on: e.step.on, color: "red" } : undefined;
		return { shape: "circle", on: e.step.on, color: "red", ...(e.kind === "choice" && { then: e.name }) };
	}
	/** The likeliest ones for his words, best first. */
	near(said: string, view?: View, n = 24, only?: (e: Entry) => boolean): Entry[] {
		const q = [...new Set(words(said))].filter(w => !SMALL.has(w)); if (!q.length) return [];
		const own = this.#own(view), all = [...this.#all()].filter(e => (!only || only(e)) && !this.#twice(e, own)), many = new Map<string, number>();
		for (const e of all) for (const w of new Set([...e.words].map(stem))) many.set(w, (many.get(w) ?? 0) + 1);
		const want = q.map(w => ({ w, s: stem(w), like: new Set([...ALIKE.get(w) ?? []].map(stem)), worth: Math.log(2 + all.length / (1 + (many.get(stem(w)) ?? 0))) }));
		const total = want.reduce((t, w) => t + w.worth, 0), scored: [Entry, number][] = [];
		for (const e of all) {
			const own = [...e.words].filter(w => !SMALL.has(w) || e.words.size < 2), stems = new Set(own.map(stem)), about = new Set([...e.about].map(stem));
			let got = 0, hit = 0;
			for (const { w, s, like, worth } of want) {
				const m = stems.has(s) ? 1 : [...stems].some(x => like.has(x)) ? .75 : w.length > 3 && own.some(x => x.startsWith(w) || w.length > 4 && x.length > 3 && w.startsWith(x)) ? .7 : 0;
				if (m) hit++;
				got += worth * (m || (about.has(s) ? .45 : [...about].some(x => like.has(x)) ? .25 : 0));
			}
			if (!got || !hit && got < total * .3) continue;
			const whole = own.length ? hit / own.length : 0;
			scored.push([e, got / total * (.7 + .3 * Math.min(1, whole)) * (this.#here(e, view) ? 1.35 : e.pid === this.front ? 1.1 : .8) * (e.off ? .8 : 1)]);
		}
		const seen = new Set<string>();
		return scored.sort((a, b) => b[1] - a[1]).filter(([e, s], _, l) => {
			// Distinct tabs can have the same title and path, and sliders the same label.
			const key = !e.pid && typeof e.step.on === "string" ? e.step.on : `${e.app}|${e.window}|${e.in}|${e.key}`;
			if (s <= l[0][1] * .3 || seen.has(key)) return false;
			seen.add(key); return true;
		}).slice(0, n).map(([e]) => e);
	}
	/** One short line for the model, with the exact way to do it. */
	line(e: Entry) {
		const { step } = e, q = JSON.stringify(e.name.slice(0, 90)), id = typeof step.on === "string" ? step.on : "";
		const how = e.kind === "menu" ? `menu ${JSON.stringify(step.path)}` : e.kind === "command" ? step.act === "command" ? `command ${step.command} ${q}` : `slash command ${q}, typed in the message field` : e.kind === "choice" ? `choice ${q} in ${id} ${JSON.stringify(e.in)}` :
			e.kind === "text" ? `words ${q} at ${JSON.stringify(step.on)}` : `${id} ${e.role?.replace(/^./, c => c.toLowerCase()) ?? "control"} ${q}${e.in ? ` in ${JSON.stringify(e.in.slice(0, 50))}` : ""}`;
		return `${how} (${[e.kind === "page" || e.kind === "choice" && !e.pid ? `tab ${JSON.stringify((e.title ?? "").slice(0, 50))}` : e.app + (e.window && e.pid !== this.front ? `, window ${e.window}` : ""), e.off && "off now", e.on && "on", e.unread && "opens a list, contents not read", e.keys, e.effect !== "unknown" && e.effect, e.from, e.detail?.slice(0, 90)].filter(Boolean).join("; ")})`;
	}
	/** What goes to the model with his words. FRONT already has the front window's controls. */
	hints(said: string, view?: View) {
		const shown = new Set((Array.isArray(view?.front?.controls) ? view.front.controls : []).map((l: unknown) => /^k\d+/.exec(String(l))?.[0]));
		return this.near(said, view, 20, e => !(e.kind === "control" && shown.has(e.step.on as string))).map(e => this.line(e)).join("\n");
	}
	/** For the model and for agents: by words, or everything in one app. */
	find(said: string, app: string | undefined, view: View | undefined, n = 60) {
		const want = app && plain(app), only = want ? (e: Entry) => plain(e.app).includes(want) || plain(e.title ?? "").includes(want) : undefined;
		return (words(said).some(w => !SMALL.has(w)) ? this.near(said, view, n, only) : [...this.#all()].filter(e => only ? only(e) : this.#here(e, view)).slice(0, n)).map(e => this.line(e));
	}
}
