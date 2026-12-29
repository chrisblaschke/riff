// What the engine works on. A page Riff made lives in its own folder (here); a real site lives in someone's project (server/apps/).
import { basename, join } from "node:path";
import { applyOps, load, save, toHtml, type Change, type Doc } from "./doc.ts";
import type { Ready } from "./media.ts";
import type { Op } from "./ops.ts";
import { screenshot } from "./shot.ts";

export type Place = { file: string; line: number; column?: number; component?: string };
export type Past = { n: number; heard: string; changes: Change[]; before: Doc; after: Doc };
/** What a page can ask of the engine that holds it. */
export type Host = { send: (m: object) => void; paint: () => void; history: () => void; save: () => void; /** Asked right before a change goes into the source. Says why not, if it mustn't. */ publish?: (n: number) => (() => Promise<string | undefined>) | undefined };

export interface Page {
	/** Added to Astra's instructions. */
	readonly prompt: string;
	/** Whether the server can render this page by itself, for the readability check. */
	readonly renders: boolean;
	host?: Host;
	/** The folder its code is in, and the name of its session. */
	readonly folder: string;
	readonly key: string;
	load(): Promise<Doc>;
	/** Changes from before a restart that can still be undone. */
	past?(): Past[];
	apply(doc: Doc, ops: Op[], prefix: string, changes?: Change[]): Doc;
	/** Make what's on disk match `doc`. Throws with a plain sentence when it can't. */
	save(doc: Doc, message: string): Promise<void>;
	/** The page as Astra reads it. */
	describe(doc: Doc, hostOnly?: boolean): string;
	view(doc: Doc): object;
	/** Keep a photo or clip with the page. Gives the address the page can show it at. */
	media(m: Ready): Promise<string>;
	shot(doc: Doc): Promise<string>;
	/** Told right away what `save` will be asked for, so work that's no longer wanted can stop. */
	expect?(doc: Doc): void;
	/** Fence these request ids immediately. Return only edits already published. */
	stopMac?(ids: ReadonlySet<number>): Promise<Set<number>>;
	/** The edit waiting for a go-ahead, and giving it: by that same object, or by its number. */
	readonly held?: object;
	allow?(which: unknown): void;
	/** Messages from the page itself. */
	receive?(m: any): void;
	close?(): void;
	/** Nobody has it open, and someone does again. */
	rest?(): void;
	wake?(): void;
	/** The browser tab in use, for a real site. */
	tab?: string;
	/** Which tab a change belongs to, as its handles only mean something there. */
	bind?(n: number, tab?: string, like?: number): void;
	locate(id: string, doc: Doc): Promise<Place | undefined>;
}

export class OwnPage implements Page {
	prompt = ""; renders = true;
	constructor(readonly dir: string) {}
	get folder() { return this.dir; }
	get key() { return basename(this.dir); }
	load() { return load(this.dir); }
	apply = applyOps;
	save(doc: Doc, message: string) { return save(this.dir, doc, message); }
	describe(doc: Doc) {
		return doc.body ? `PAGE (title "${doc.title}"; fonts: ${doc.fonts.join(", ") || "none"})\n<style>\n${doc.css}\n</style>\n<body>\n${doc.body.replace(/ data-r="([^"]*)"/g, " @$1")}\n</body>` : "PAGE is blank. Nothing exists yet.";
	}
	view({ title, fonts, css, body, tweaks }: Doc) { return { title, fonts, css, body, tweaks }; }
	async media(m: Ready) { await Bun.write(join(this.dir, "media", m.file), m.bytes); return `media/${m.file}`; }
	shot = (doc: Doc) => screenshot(doc, this.dir);
	async locate(id: string, doc: Doc) {
		const html = toHtml(doc, false, true), at = html.indexOf(`data-r="${id}"`);
		return at < 0 ? undefined : { file: "index.html", line: html.slice(0, at).split("\n").length };
	}
}
