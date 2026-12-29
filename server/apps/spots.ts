// Turns what the page says about where an element came from into a file and position in the project.
import { readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { SourceMapConsumer } from "source-map-js";
import type { Fact, Spot } from "./facts.ts";
import type { Project } from "./project.ts";

export type Pos = { file: string; line?: number; col?: number };

async function pathIn(project: Project, raw: string): Promise<string | undefined> {
	let p = raw.replace(/^file:\/\//, "").replace(/[?#].*$/, "");
	try { p = decodeURIComponent(p); } catch { /* a literal % */ }
	if (!p.startsWith("[project]/")) return project.allow(p);
	// Turbopack counts from the workspace root, which can be above the project.
	const parts = p.slice(10).split("/");
	for (let i = 0; i < parts.length; i++) { const ok = await project.allow(parts.slice(i).join("/")); if (ok) return ok; }
}

const maps = new Map<string, { at: number; map: SourceMapConsumer }>();
/** A server component's position is in Next's compiled output. The source map beside it leads back to the code. */
async function original(project: Project, frame: string): Promise<Pos | undefined> {
	const m = /file:\/\/(\/[^\s()?]*\.m?js)(?:\?.*)?:(\d+):(\d+)\)?$/.exec(frame);
	if (!m) return;
	const next = join(project.root, ".next") + "/";
	let js = m[1], s: Awaited<ReturnType<typeof stat>> | undefined;
	for (let i = 0; i < 3 && !s; i++) { // React encodes the path it was given, which was already encoded
		js = resolve(i ? decodeURIComponent(js) : js);
		if (js.startsWith(next)) s = await stat(js + ".map").catch(() => undefined);
	}
	const path = js + ".map";
	if (!s?.isFile() || Number(s.size) > 60_000_000) return;
	let have = maps.get(path);
	if (have?.at !== s.mtimeMs) {
		have = { at: Number(s.mtimeMs), map: new SourceMapConsumer(JSON.parse(await readFile(path, "utf8"))) };
		maps.set(path, have);
		if (maps.size > 40) maps.delete(maps.keys().next().value!);
	}
	const o = have.map.originalPositionFor({ line: +m[2], column: +m[3] - 1 });
	if (!o.source) return;
	const source = o.source.replace(/^turbopack:\/\/\/?/, ""), file = await pathIn(project, source.startsWith("[project]") || source.startsWith("/") || source.startsWith("file:") ? source : resolve(dirname(js), source));
	return file ? { file, line: o.line, col: o.column + 1 } : undefined;
}

export async function spotIn(project: Project, s: Spot): Promise<Pos | undefined> {
	if (s.file) { const file = await pathIn(project, s.file); return file ? { file, line: s.line, col: s.col } : undefined; }
	for (const frame of (s.stack ?? "").split("\n").filter(l => l.includes("/.next/")).slice(0, 6)) {
		const got = await original(project, frame).catch(() => undefined);
		if (got) return got;
	}
}

/** For sites that are plain files: the one behind this address. */
export async function fileOf(project: Project, f: Fact): Promise<string | undefined> {
	let path: string;
	try { path = decodeURIComponent(new URL(f.url).pathname).replace(/^\/+/, ""); } catch { return; }
	for (const base of ["", "public/", "src/"]) for (const p of path === "" || path.endsWith("/") ? [path + "index.html"] : [path, path + ".html", path + "/index.html"]) {
		const ok = await project.allow(base + p);
		if (ok && /\.html?$/.test(ok)) return ok;
	}
}
