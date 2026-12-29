// The only door to a project's files. Everything Riff reads or writes in someone's site goes through here.
import { mkdtemp, open, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { chmodSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import type { Remote } from "./remote.ts";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

const TEXT = new Set([".tsx", ".jsx", ".ts", ".js", ".mjs", ".mts", ".css", ".scss", ".less", ".html", ".htm", ".astro", ".svelte", ".vue", ".md", ".mdx", ".json", ".yaml", ".yml", ".txt"]);
const SECRET = /^\.env|\.(pem|key|p8|p12|pfx)$|^(id_[a-z0-9]+|credentials|secrets?)(\.|$)|^\.(npmrc|netrc|git-credentials)$/i;
const SKIP = new Set(["node_modules", ".git", ".next", ".astro", ".svelte-kit", ".react-router", "dist", "build", "out", "coverage"]);
const LIMIT = 600_000;

export async function run(cwd: string, cmd: string[], input?: string): Promise<{ code: number; out: string }> {
	const p = Bun.spawn(cmd, { cwd, stdin: input === undefined ? "ignore" : new Blob([input]), stdout: "pipe", stderr: "ignore" });
	const out = await new Response(p.stdout).text();
	return { code: await p.exited, out };
}

export class Project {
	readonly git: Promise<boolean>;
	private constructor(readonly root: string, readonly remote?: Remote) { this.git = run(root, ["git", "rev-parse", "--is-inside-work-tree"]).then(r => r.code === 0, () => false); }
	static async open(root: string, remote?: Remote) { return new Project(await realpath(root), remote); }

	/** A path inside the project that Riff may touch, relative to its root, or undefined. */
	async allow(path: string): Promise<string | undefined> {
		if (!path || path.includes("\0")) return;
		const full = resolve(this.root, path), inside = (p: string) => { const r = relative(this.root, p); return r && !r.startsWith("..") && !isAbsolute(r) ? r : undefined; };
		const rel = inside(full);
		if (!rel || !this.#fine(rel)) return;
		// The real location counts, so a link can't lead out of the project or to a file that isn't allowed.
		const real = await realpath(full).then(inside, () => undefined);
		if (!real || !this.#fine(real)) return;
		const s = await stat(join(this.root, real));
		if (!s.isFile() || s.size > LIMIT) return;
		if (await this.git && !(await this.files()).includes(real) && (await run(this.root, ["git", "check-ignore", "-q", "--", real])).code === 0) return;
		return real;
	}
	#fine(rel: string) {
		const parts = rel.split(sep);
		return !parts.some(p => SKIP.has(p) || SECRET.test(p)) && TEXT.has(extname(basename(rel)).toLowerCase());
	}

	/** Quick look at a file from `files`, for searching. Never follows a link out of the project. */
	async peek(file: string) { const full = join(this.root, file); return await realpath(full).then(p => p === full, () => false) ? Bun.file(full).text().catch(() => undefined) : undefined; }
	async read(path: string): Promise<{ file: string; text: string } | undefined> {
		const file = await this.allow(path);
		if (!file) return;
		const bytes = await readFile(join(this.root, file)), text = bytes.toString("utf8");
		return Buffer.from(text, "utf8").equals(bytes) ? { file, text } : undefined; // not UTF-8, so it couldn't be put back exactly
	}

	/** Compare at the last possible moment. A cancellable save stages a
	 * complete file, then publishes it with a single rename. */
	async write(file: string, was: string, now: string, signal?: AbortSignal) {
		if (await this.allow(file) !== file) throw new Error(`Riff may not change ${file}`);
		const path = join(this.root, file);
		if (signal) {
			signal.throwIfAborted();
			if (readFileSync(path, "utf8") !== was) return false;
			const tmp = path + ".riff-" + crypto.randomUUID();
			try {
				writeFileSync(tmp, now, { flag: "wx", mode: 0o600 });
				chmodSync(tmp, statSync(path).mode & 0o777);
				if (this.remote) {
					if (!await this.remote.push(file, now, signal)) return false;
				} else {
					signal.throwIfAborted();
					if (readFileSync(path, "utf8") !== was) return false;
				}
				renameSync(tmp, path);
				return true;
			} finally { try { unlinkSync(tmp); } catch { /* already published */ } }
		}
		const f = await open(path, "r+");
		try {
			if (await f.readFile("utf8") !== was) return false;
			if (this.remote && !await this.remote.push(file, now)) return false; // theirs is in the file now
			const bytes = Buffer.from(now, "utf8");
			await f.write(bytes, 0, bytes.length, 0);
			await f.truncate(bytes.length);
			return true;
		} finally { await f.close(); }
	}

	/** Every file Riff may read, newest listing each time it's asked after a few seconds. */
	#list?: { at: number; files: Promise<string[]> };
	files() {
		if (!this.#list || Date.now() - this.#list.at > 5000) this.#list = { at: Date.now(), files: this.#scan() };
		return this.#list.files;
	}
	async #scan() {
		const all = await this.git
			? (await run(this.root, ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"])).out.split("\0")
			: [...new Bun.Glob("**/*").scanSync({ cwd: this.root, onlyFiles: true, followSymlinks: false })];
		return all.filter(f => f && this.#fine(f)).slice(0, 20_000);
	}

	/** The lines of a file that are someone's uncommitted work, as text. `ours` are lines Riff itself wrote. */
	async uncommitted(file: string, ours: Set<string>): Promise<{ all: boolean; lines: Set<number> }> {
		const none = { all: false, lines: new Set<number>() };
		if (!await this.git) return none;
		if ((await run(this.root, ["git", "ls-files", "--error-unmatch", "--", file])).code) return { all: true, lines: new Set() };
		const { out } = await run(this.root, ["git", "diff", "-U0", "--no-color", "--no-ext-diff", "HEAD", "--", file]);
		let at = 0;
		for (const line of out.split("\n")) {
			const m = /^@@ -\S+ \+(\d+)/.exec(line);
			if (m) at = +m[1];
			else if (at && line.startsWith("+")) { if (!ours.has(line.slice(1))) none.lines.add(at); at++; }
		}
		return none;
	}

	/** Put `from`→`to` onto a file that may have moved on since, or say it can't be done. */
	async merge(current: string, from: string, to: string): Promise<string | undefined> {
		if (current === from) return to;
		return withFiles([current, from, to], async (dir, [c, f, t]) => {
			const r = await run(dir, ["git", "merge-file", "-p", "-q", c, f, t]);
			return r.code === 0 ? r.out : undefined;
		});
	}
}

async function withFiles<T>(texts: string[], use: (dir: string, names: string[]) => Promise<T>) {
	const dir = await mkdtemp(join(tmpdir(), "riff-merge-"));
	try {
		const names = texts.map((_, i) => String(i));
		await Promise.all(texts.map((t, i) => Bun.write(join(dir, names[i]), t)));
		return await use(dir, names);
	} finally { await rm(dir, { recursive: true, force: true }); }
}

/** Which lines of `was` (1-based) a change replaces, and the lines it adds. */
export const changed = (was: string, now: string) => withFiles([was, now], async (dir, [a, b]) => {
	const { out } = await run(dir, ["git", "diff", "--no-index", "-U0", "--no-color", "--no-ext-diff", a, b]), old: number[] = [], added: string[] = [];
	let at = 0;
	for (const line of out.split("\n")) {
		const m = /^@@ -(\d+)/.exec(line);
		if (m) at = +m[1];
		else if (at && line.startsWith("-")) old.push(at++);
		else if (at && line.startsWith("+")) added.push(line.slice(1));
	}
	return { old, added };
});
