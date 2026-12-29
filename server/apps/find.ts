// Which project a site in the browser belongs to: from its address, to the process serving it, to the folder it runs in.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readlink, realpath, stat } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { run } from "./project.ts";
import { Remote } from "./remote.ts";

export type Site = { id: string; name: string; root: string; origins: string[]; /** On a shared pages server: the page's path there. `root` is Riff's copy. */ page?: string };
type Server = { port: number; pid: number; cwd: string; cmd: string };

/** Every server of ours listening on this machine. */
async function servers(): Promise<Server[]> {
	const { out } = await run("/", ["ss", "-ltnpH"]), seen = new Map<number, Server>();
	await Promise.all(out.split("\n").map(async line => {
		const port = +(/:(\d+)\s/.exec(line)?.[1] ?? 0), pid = +(/pid=(\d+)/.exec(line)?.[1] ?? 0);
		if (!port || !pid || pid === process.pid || seen.has(port)) return;
		const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => ""), cmd = (await Bun.file(`/proc/${pid}/cmdline`).text().catch(() => "")).replaceAll("\0", " ").trim();
		if (cwd) seen.set(port, { port, pid, cwd, cmd });
	}));
	return [...seen.values()];
}
/** Tailnet HTTPS addresses and the local port each one leads to. */
async function shared(): Promise<Map<string, number>> {
	const { out, code } = await run("/", ["tailscale", "serve", "status", "--json"]).catch(() => ({ out: "", code: 1 })), map = new Map<string, number>();
	if (code) return map;
	for (const [host, cfg] of Object.entries<any>(JSON.parse(out || "{}").Web ?? {})) {
		const port = /^https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)/.exec(cfg.Handlers?.["/"]?.Proxy ?? "")?.[1];
		if (port) map.set(`https://${host.replace(/:443$/, "")}`, +port);
	}
	return map;
}
function rootOf(cwd: string) {
	for (let d = cwd; d !== dirname(d) && d !== homedir(); d = dirname(d)) if (existsSync(join(d, "package.json"))) return d;
	return cwd === "/" || cwd === homedir() ? undefined : existsSync(join(cwd, "index.html")) ? cwd : undefined;
}
export const loopback = (origin: string) => { try { return /^(localhost|127\.0\.0\.1|\[::1\]|.*\.localhost)$/.test(new URL(origin).hostname); } catch { return false; } };

const list = (dir: string) => join(dir, ".sites");
const idOf = (root: string) => `${basename(root).toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${createHash("sha256").update(root).digest("hex").slice(0, 6)}`;

export async function saved(dir: string): Promise<Site[]> {
	const names = await readdir(list(dir)).catch(() => [] as string[]);
	return (await Promise.all(names.map(n => Bun.file(join(list(dir), n, "site.json")).json().catch(() => undefined)))).filter(Boolean);
}
export async function remember(dir: string, root: string, origin?: string): Promise<Site> {
	root = await realpath(resolve(root.replace(/^~(?=\/|$)/, homedir())));
	if (root === "/" || root === homedir() || homedir().startsWith(root + "/")) throw new Error("Pick the project's own folder.");
	const id = idOf(root), have = (await saved(dir)).find(s => s.id === id), site: Site = { id, name: basename(root), root, origins: [...new Set([...(have?.origins ?? []), ...(origin ? [origin] : [])])] };
	if (origin) for (const other of await saved(dir)) if (other.id !== id && other.origins.includes(origin)) await Bun.write(join(list(dir), other.id, "site.json"), JSON.stringify({ ...other, origins: other.origins.filter(o => o !== origin) }));
	await mkdir(join(list(dir), id), { recursive: true });
	await Bun.write(join(list(dir), id, "site.json"), JSON.stringify(site));
	return site;
}
export const home = (dir: string, site: Site) => join(list(dir), site.id);

/** A page on the shared pages server, which has no project folder: the published file is the source. */
export async function sharedPage(dir: string, url: string): Promise<Site | undefined> {
	const page = Remote.path(url);
	if (!page) return;
	const id = idOf("page:" + page), root = join(resolve(dir), ".pages", id), site: Site = { id, name: basename(page), root, origins: [], page };
	await mkdir(root, { recursive: true });
	await mkdir(home(dir, site), { recursive: true });
	await Bun.write(join(home(dir, site), "site.json"), JSON.stringify(site));
	return site;
}

export type Found = { root: string; hits: number; at: number };
const CODE = (process.env.RIFF_CODE_ROOTS ?? "~/code").split(":").map(p => p.replace(/^~(?=\/|$)/, homedir()));
/** Words from the page that are likely to be in its code as they are. */
export function phrases(outline: string): string[] {
	const all = outline.split("\n").map(l => /^\s*<[a-z][\w-]* @[^\s>]+(?: [\w-]+="[^"]*")*>(.*?)(?: \(off screen\))?$/.exec(l)?.[1] ?? "");
	const cut = all.map(t => t.split(/["'’‘“”&{}<>`\\]/).map(p => p.trim()).sort((a, b) => b.length - a.length)[0]).map(p => p.length > 44 ? p.slice(0, 44).replace(/\s+\S*$/, "") : p);
	return [...new Set(cut)].filter(p => p.length >= 12 && / /.test(p)).sort((a, b) => b.length - a.length).slice(0, 24);
}
/** Projects whose code has the words on this page, best first. */
export async function search(outline: string, roots = CODE): Promise<Found[]> {
	const words = phrases(outline);
	if (words.length < 2) return [];
	const types = ["html", "htm", "tsx", "jsx", "ts", "js", "mjs", "astro", "svelte", "vue", "md", "mdx", "json", "yaml", "yml"];
	const { out } = await run("/", ["timeout", "25", "rg", "-oNF", "--null", "--no-messages", "--max-filesize", "1M", "-g", `*.{${types}}`, ...["node_modules", "dist", "build", "out", ".next"].flatMap(d => ["-g", `!${d}`]), ...words.flatMap(w => ["-e", w]), "--", ...roots.filter(existsSync)]).catch(() => ({ out: "" }));
	const byFile = new Map<string, Set<string>>(), found = new Map<string, { hits: Set<string>; at: number }>();
	for (const line of out.split("\n")) { const [file, word] = line.split("\0"); if (word) byFile.set(file, (byFile.get(file) ?? new Set()).add(word)); }
	for (const [file, hits] of byFile) {
		let root = rootOf(dirname(file));
		for (let d = dirname(file); !root && d !== dirname(d) && d !== homedir(); d = dirname(d)) if (existsSync(join(d, ".git"))) root = d;
		if (!root || roots.includes(root)) continue;
		const f = found.get(root) ?? { hits: new Set<string>(), at: 0 };
		hits.forEach(h => f.hits.add(h)); f.at = Math.max(f.at, (await stat(file).catch(() => undefined))?.mtimeMs ?? 0);
		found.set(root, f);
	}
	const need = Math.max(2, words.length * .25);
	return [...found].map(([root, f]) => ({ root, hits: f.hits.size, at: f.at })).filter(f => f.hits >= need).sort((a, b) => b.hits - a.hits || b.at - a.at);
}

/** `near` is whether the browser is on this machine. Otherwise its localhost is some other computer's. */
export async function resolveSite(dir: string, origin: string, near: boolean): Promise<Site | undefined> {
	const url = new URL(origin), map = await shared(), ours = loopback(origin) ? near : map.has(url.origin) || url.hostname.split(".")[0] === hostname().toLowerCase();
	if (ours) {
		// Ask the running process first: a port can be reused by another project after we remembered it.
		const port = map.get(url.origin) ?? (loopback(origin) || url.protocol === "http:" ? +(url.port || 80) : 0), s = (await servers()).find(s => s.port === port), root = s && rootOf(s.cwd);
		if (root) return remember(dir, root, url.origin);
	}
	return (await saved(dir)).find(s => s.origins.includes(url.origin));
}

/** Dev servers running here now, with an address to open each one at. */
export async function running() {
	const map = await shared(), found = await Promise.all((await servers()).map(async s => {
		const root = rootOf(s.cwd);
		if (!root || !/(^|\/)(node|bun|deno|python[\d.]*|ruby|php|next-server|hugo|caddy)\b/.test(s.cmd.split(" ")[0]) && !/^next-server/.test(s.cmd)) return;
		const page = await fetch(`http://127.0.0.1:${s.port}/`, { signal: AbortSignal.timeout(1500), headers: { accept: "text/html" }, redirect: "manual" }).catch(() => undefined);
		if (!page || (page.status < 300 && !/html/.test(page.headers.get("content-type") ?? ""))) return;
		const url = [...map].find(([, p]) => p === s.port)?.[0];
		return { name: basename(root), root, port: s.port, url: url ?? `http://127.0.0.1:${s.port}`, shared: !!url };
	}));
	return found.filter(f => !!f).sort((a, b) => a.name.localeCompare(b.name));
}
