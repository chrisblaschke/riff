import { afterAll, expect, spyOn, test } from "bun:test";
import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import { Project } from "../server/apps/project.ts";
import * as writer from "../server/apps/writer.ts";
import { SitePage } from "../server/apps/site.ts";
import { Draft, remove, toJsx } from "../server/apps/edits.ts";
import { around } from "../server/apps/around.ts";

const made: string[] = [];
afterAll(() => Promise.all(made.map(d => rm(d, { recursive: true, force: true }))));
const HTML = `<main class="wrap">\n  <h1 class="title">Hello</h1>\n  <p class="lede">Words</p>\n</main>\n`;

/** A committed project, and a page that answers for the h1 the way the browser would. */
async function open() {
	const dir = await mkdtemp(join(process.env.HOME!, ".cache/riff-test-")), root = join(dir, "app"), file = join(root, "index.html");
	made.push(dir);
	await mkdir(root); await Bun.write(file, HTML); await Bun.write(join(root, ".env"), "KEY=1");
	await $`git init -q && git add index.html && git -c user.name=t -c user.email=t@t commit -qm x`.cwd(root);
	const page = new SitePage({ id: "t", name: "t", root, origins: [] }, join(dir, "riff")), sent: any[] = [];
	const el = { id: "2", tag: "h1", cls: "title", text: "Hello", html: `<h1 class="title">Hello</h1>`, url: "/", nth: [0, 1], chain: [] };
	page.host = { send: (m: any) => { sent.push(m); if (m.type === "query") queueMicrotask(() => page.receive({ type: "reply", ask: m.ask, facts: m.ops.map(() => ({ el, n: 1, from: "Hello" })) })); }, paint() {}, history() {}, save() {} } as any;
	const blank = await page.load(), words = page.apply(blank, [{ t: "text", id: "2", text: "Hi there" }], "2");
	const save = (doc: typeof blank) => { page.expect(doc); return page.save(doc, "say hi"); };
	return { root, file, blank, words, save, page, read: () => Bun.file(file).text() };
}

test("undo takes out only Riff's own change and keeps what someone else wrote since", async () => {
	const t = await open();
	await t.save(t.words);
	expect(await t.read()).toBe(HTML.replace("Hello", "Hi there"));
	await Bun.write(t.file, (await t.read()) + "<!-- theirs -->\n");
	await t.save(t.blank);
	expect(await t.read()).toBe(HTML + "<!-- theirs -->\n");
});
test("someone's uncommitted line is left alone until they say go ahead", async () => {
	const t = await open(), theirs = HTML.replace("Hello", "Hello  ");
	await Bun.write(t.file, theirs);
	await t.save(t.words).catch(() => {});
	expect(await t.read()).toBe(theirs);
});
test("an undo that would overwrite someone's newer version of the line leaves it", async () => {
	const t = await open();
	await t.save(t.words);
	const theirs = HTML.replace("Hello", "Their words");
	await Bun.write(t.file, theirs);
	await t.save(t.blank).catch(() => {});
	expect(await t.read()).toBe(theirs);
});
test("never reads secrets or leaves the project folder", async () => {
	const t = await open(), p = await Project.open(t.root);
	await symlink("/etc/hostname", join(t.root, "out.css"));
	for (const f of [".env", "../riff/x", "/etc/passwd", "out.css", ".git/config"]) {
		expect(await p.read(f).catch(() => undefined)).toBeUndefined();
		expect(await p.write(f, "", "x").catch(() => false)).toBeFalsy();
	}
});
test("Stop while waiting for page facts drops the preview and fences a queued snapshot", async () => {
	const t = await open(), asked = Promise.withResolvers<void>();
	t.page.host!.send = () => asked.resolve();
	const current = t.save(t.words), queued = t.save(t.words);
	await asked.promise;
	const saved = await t.page.stopMac(new Set([2]));
	await Promise.all([current, queued]);
	expect(saved.size).toBe(0);
	await t.save(t.words); expect(t.page.view(t.words).edits).toEqual([]);
	expect(await t.read()).toBe(HTML);
});

test("Stop cancels a background source writer, including a late successful answer", async () => {
	const t = await open(), started = Promise.withResolvers<AbortSignal>(), finish = Promise.withResolvers<void>();
	const write = spyOn(writer, "write").mockImplementation(async (d, _, __, ___, signal) => {
		started.resolve(signal!); await finish.promise;
		await d.text("index.html"); d.set("index.html", "late");
	});
	try {
		const code = t.page.apply(t.blank, [{ t: "code", id: "2", brief: "change" }], "2");
		await t.save(code); const signal = await started.promise;
		const saved = await t.page.stopMac(new Set([2]));
		expect(signal.aborted).toBe(true); expect(saved.size).toBe(0);
		finish.resolve(); await Bun.sleep(30); await t.save(code);
		expect(write).toHaveBeenCalledTimes(1); expect(await t.read()).toBe(HTML);
		expect(t.page.view(code).edits).toEqual([]);
	} finally { write.mockRestore(); }
});

test("Stop either side of publication leaves one whole file, accurate history and no retry", async () => {
	for (const published of [false, true]) {
		const t = await open(), reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
		const real = Project.prototype.write;
		const hook = spyOn(Project.prototype, "write").mockImplementation(async function(this: Project, ...args) {
			const result = published && await real.apply(this, args);
			reached.resolve(); await release.promise;
			return published ? result : real.apply(this, args);
		});
		try {
			const save = t.save(t.words); await reached.promise;
			const stopping = t.page.stopMac(new Set([2])); release.resolve();
			const saved = await stopping; await save;
			expect(saved.has(2)).toBe(published);
			for (const type of ["landed", "missed", "broke"]) t.page.receive({ type, n: 2, what: "late" });
			await t.save(t.words);
			expect(hook).toHaveBeenCalledTimes(1);
			expect(await t.read()).toBe(published ? HTML.replace("Hello", "Hi there") : HTML);
			expect(t.page.view(t.words).edits).toHaveLength(published ? 1 : 0);
			if (published) { await t.save(t.blank); expect(await t.read()).toBe(HTML); }
		} finally { hook.mockRestore(); }
	}
});

test("Stop cancels an in-flight landing repair and leaves the first save intact", async () => {
	const t = await open(); await t.save(t.words);
	const started = Promise.withResolvers<AbortSignal>(), finish = Promise.withResolvers<void>();
	const write = spyOn(writer, "write").mockImplementation(async (d, _, __, ___, signal) => {
		started.resolve(signal!); await finish.promise; await d.text("index.html"); d.set("index.html", "late");
	});
	try {
		t.page.receive({ type: "missed", n: 2, what: "missing title" });
		const signal = await started.promise;
		expect((await t.page.stopMac(new Set([2]))).has(2)).toBe(true);
		expect(signal.aborted).toBe(true); finish.resolve(); await Bun.sleep(30);
		await t.save(t.words); expect(await t.read()).toBe(HTML.replace("Hello", "Hi there"));
		expect(t.page.view(t.words).edits[0].landed).toBe(true);
	} finally { write.mockRestore(); }
});

test("Stop between files keeps only the published file in the Undo journal", async () => {
	const t = await open(), next = join(t.root, "extra.html");
	await Bun.write(next, "<div>Before</div>");
	const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: t.root }).exitCode;
	expect(git("add", "extra.html")).toBe(0);
	expect(git("-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", "extra", "--", "extra.html")).toBe(0);
	const write = spyOn(writer, "write").mockImplementation(async d => {
		await d.text("index.html"); await d.text("extra.html");
		d.set("index.html", "<h1>First</h1>"); d.set("extra.html", "<div>After</div>");
	});
	const published = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), real = Project.prototype.write;
	const hook = spyOn(Project.prototype, "write").mockImplementation(async function(this: Project, ...args) {
		const ok = await real.apply(this, args); published.resolve(); await release.promise; return ok;
	});
	try {
		const code = t.page.apply(t.blank, [{ t: "code", id: "2", brief: "both" }], "2");
		await t.save(code); await published.promise;
		const stopped = t.page.stopMac(new Set([2])); release.resolve();
		expect((await stopped).has(2)).toBe(true);
		expect(await t.read()).toBe("<h1>First</h1>");
		expect(await Bun.file(next).text()).toBe("<div>Before</div>");
		expect(hook).toHaveBeenCalledTimes(1);
		await t.save(t.blank); expect(await t.read()).toBe(HTML);
		expect(hook).toHaveBeenCalledTimes(2);
	} finally { hook.mockRestore(); write.mockRestore(); }
});

test("Stop while a compile-error rollback is still preparing doesn't apply the rollback or retry", async () => {
	const t = await open(); await t.save(t.words);
	const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), real = Project.prototype.write;
	const hook = spyOn(Project.prototype, "write").mockImplementation(async function(this: Project, ...args) {
		reached.resolve(); await release.promise; return real.apply(this, args);
	});
	try {
		t.page.receive({ type: "broke", what: "compile error" }); await reached.promise;
		const stopped = t.page.stopMac(new Set([2])); release.resolve();
		expect((await stopped).has(2)).toBe(true); await t.save(t.words);
		expect(hook).toHaveBeenCalledTimes(1);
		expect(await t.read()).toBe(HTML.replace("Hello", "Hi there"));
	} finally { hook.mockRestore(); }
});

test("new markup becomes valid JSX", () => {
	expect(toJsx(`<label for="a" class="x">{1}<input type=text tabindex="0"><svg stroke-width="2" aria-hidden="true"></svg></label>`))
		.toBe(`<label htmlFor="a" className="x">{"{"}1{"}"}<input type="text" tabIndex="0" /><svg strokeWidth="2" aria-hidden="true"></svg></label>`);
});

// A site with Astro's toolbar off says nothing about where an element comes from, and its nav lives in another file.
async function sections() {
	const t = await open(), put = (f: string, s: string) => Bun.write(join(t.root, f), s);
	await put("src/pages/index.astro", `---\nimport Nav from "../Nav.astro";\nimport Deck from "../Deck.astro";\n---\n<Nav /><Deck />\n`);
	await put("src/Nav.astro", `<nav><a href="#deck">Deck</a></nav>\n`); await put("src/Deck.astro", `<section id="deck"><h2>Deck</h2></section>\n`); await put("src/Other.astro", `<p>Other</p>\n`);
	await $`git add src && git -c user.name=t -c user.email=t@t commit -qm y`.cwd(t.root);
	return { ...t, project: await Project.open(t.root) };
}
const deck = { id: "3", tag: "section", cls: "", text: "", html: `<section id="deck"><h2>Deck</h2></section>`, url: "/", nth: [0, 1], chain: [] } as any;

test("a section with no class or source location still finds its file, the page that uses it and the nav", async () => {
	const t = await sections(), got = await around(t.project, ["src/Deck.astro"], { names: ["deck"], words: ["remove", "deck"] });
	expect([...got.show].sort()).toEqual(["src/Deck.astro", "src/Nav.astro", "src/pages/index.astro"]); expect(got.all).not.toContain("src/Other.astro");
});
test("a section something links to is more than its own markup, so it isn't just cut out", async () => {
	const t = await sections(), d = new Draft(t.project);
	expect(await remove(d, { el: { ...deck, src: { file: "src/Deck.astro", line: 1, col: 1 } }, n: 1 } as any)).toBe(false); expect(d.changes()).toEqual([]);
});
test("a failed write is tried again by itself, then said with why; one that can't be done isn't retried", async () => {
	const t = await open(); let tries = 0;
	const write = spyOn(writer, "write").mockImplementation(async d => { if (++tries < 2) throw new Error("ChatGPT went quiet"); if (tries > 2) throw new writer.Cannot("The words come from a database."); await d.text("index.html"); d.set("index.html", HTML.replace("Hello", "Hi")); return "the footer"; });
	const sent: any[] = [], send = t.page.host!.send; t.page.host!.send = (m: any) => { sent.push(m); send(m); };
	const ends = (n: number) => { const go = async () => { for (;;) { const m = sent.find(m => m.type === "site" && m.n === n && /^(un)?saved$/.test(m.state)); if (m) return m; await Bun.sleep(20); } }; return go(); };
	try {
		const one = t.page.apply(t.blank, [{ t: "code", id: "2", brief: "change" }], "2");
		await t.save(one); expect(await ends(one.edits!.at(-1)!.n)).toMatchObject({ state: "saved", left: "the footer" }); expect(await t.read()).toContain("Hi<");
		const two = t.page.apply(one, [{ t: "code", id: "2", brief: "more" }], "3");
		await t.save(two); expect(await ends(two.edits!.at(-1)!.n)).toMatchObject({ state: "unsaved", why: "The words come from a database." }); expect(tries).toBe(3);
	} finally { write.mockRestore(); }
});
