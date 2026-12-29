// A page on a shared pages server, where the published file is the source. Riff works on a copy here and puts each change
// back only if nobody else has changed the page since. The server speaks plain HTTP: GET ?raw=1 with an ETag, PUT with If-Match.
import { mkdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";

const BASE = process.env.RIFF_PAGES_URL?.replace(/\/$/, ""), TOKEN = process.env.RIFF_PAGES_TOKEN_PATH?.replace(/^~(?=\/)/, homedir());

export class Remote {
	#tags = new Map<string, string>();
	constructor(readonly root: string, readonly page: string, readonly base = BASE!) {}

	/** The file behind an address on the pages server, or undefined for any other site. */
	static path(url: string, base = BASE): string | undefined {
		const u = URL.parse(url);
		if (!base || u?.origin !== new URL(base).origin) return;
		let path: string;
		try { path = decodeURIComponent(u.pathname).slice(1); } catch { return; }
		if (!path || path.endsWith("/")) path += "index.html";
		if (/\.html?$/i.test(path) && !path.split("/").some(p => !p || p.startsWith(".")) && !/[\\\0]/.test(path)) return path;
	}
	#url(file: string) { return `${this.base}/${file.split("/").map(encodeURIComponent).join("/")}`; }

	/** Bring one file up to date here. */
	async pull(file: string): Promise<string> {
		const r = await fetch(this.#url(file) + "?raw=1", { redirect: "error", signal: AbortSignal.timeout(10_000) }), tag = r.headers.get("etag");
		if (!r.ok || !tag) throw new Error(`the pages server didn't give ${basename(file)} (${r.status}).`);
		const text = await r.text(), at = join(this.root, file);
		await mkdir(dirname(at), { recursive: true });
		if (await realpath(dirname(at)) !== join(await realpath(this.root), dirname(file)).replace(/\/\.$/, "")) throw new Error("that page's folder leads somewhere else.");
		if (await readFile(at, "utf8").catch(() => undefined) !== text) await Bun.write(at, text);
		this.#tags.set(file, tag);
		return text;
	}
	/** The page and the stylesheets it links to beside it. */
	async load() {
		const html = await this.pull(this.page), at = `${this.base}/${this.page}`;
		const links = [...html.matchAll(/<link\b[^>]*>/gi)].filter(m => /\brel=["']?stylesheet/i.test(m[0])).flatMap(m => /\bhref=["']?([^"'\s>]+)/i.exec(m[0])?.[1] ?? []);
		await Promise.all(links.slice(0, 12).map(async href => {
			const u = URL.parse(href, at); let file = "";
			if (u?.origin === new URL(this.base).origin) try { file = decodeURIComponent(u.pathname).slice(1); } catch { return; }
			if (extname(file) === ".css" && !file.split("/").some(p => !p || p.startsWith("."))) await this.pull(file).catch(() => {});
		}));
	}
	/** False when someone else changed it first. Their version is here by then. */
	async push(file: string, text: string, signal?: AbortSignal): Promise<boolean> {
		const token = TOKEN ? (await readFile(TOKEN, "utf8").catch(() => "")).trim() : "", tag = this.#tags.get(file);
		signal?.throwIfAborted();
		if (!tag) { await this.pull(file); return false; }
		// The PUT is the irreversible boundary. Once dispatched, wait
		// for its receipt so a successful publish stays undoable.
		const r = await fetch(this.#url(file), { method: "PUT", redirect: "error", body: text, headers: { "If-Match": tag, ...(token && { Authorization: `Bearer ${token}` }) }, signal: AbortSignal.timeout(15_000) });
		if (r.status === 412) { await this.pull(file); return false; }
		if (!r.ok) throw new Error(`the pages server refused the change (${r.status}).`);
		// The next change needs the new tag. If someone got in between, the file here is theirs and the next change merges with it.
		const now = r.headers.get("etag");
		if (now) this.#tags.set(file, now); else await this.pull(file).catch(() => this.#tags.delete(file));
		return true;
	}
}
