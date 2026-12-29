import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { join } from "node:path";
import type { Project } from "./project.ts";

export type Swap = { remove: string[]; add: string[]; /** The same classes, for where the old ones can't be taken away. */ beside: string[] };

/** The project's own Tailwind, kept running so a class lookup takes a millisecond. Undefined when it doesn't use Tailwind 4. */
export class Tailwind {
	#next = 0; #waiting = new Map<number, (r: any) => void>(); #proc; #ready: Promise<boolean>;
	private constructor(readonly entry: string, root: string) {
		const { PATH, HOME } = process.env;
		this.#proc = Bun.spawn([process.execPath, import.meta.dir + "/tailwind-worker.ts", join(root, entry)], { cwd: root, env: { PATH, HOME }, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
		let ready: (ok: boolean) => void;
		this.#ready = new Promise(ok => ready = ok);
		createInterface({ input: Readable.fromWeb(this.#proc.stdout as any) }).on("line", line => {
			let m: any;
			try { m = JSON.parse(line); } catch { return; }
			if (m.ready) return ready(true);
			if (m.error) console.warn("tailwind:", m.error);
			this.#waiting.get(m.id)?.(m.result); this.#waiting.delete(m.id);
		});
		void this.#proc.exited.then(() => { ready(false); for (const f of this.#waiting.values()) f(null); this.#waiting.clear(); });
	}
	static async open(project: Project) {
		for (const file of (await project.files()).filter(f => /\.css$/.test(f))) {
			const css = await project.read(file);
			if (css && /@import\s+["']tailwindcss["']/.test(css.text)) return new Tailwind(file, project.root);
		}
	}
	async #ask(m: object): Promise<any> {
		if (!await this.#ready) return null;
		const id = ++this.#next;
		return new Promise(ok => {
			const timer = setTimeout(() => { this.#waiting.delete(id); ok(null); }, 4000);
			this.#waiting.set(id, r => { clearTimeout(timer); ok(r); });
			this.#proc.stdin.write(JSON.stringify({ id, ...m }) + "\n"); this.#proc.stdin.flush();
		});
	}
	swap(classes: string[], variants: string, decls: [string, string][]): Promise<Swap | null> { return this.#ask({ t: "swap", classes, variants, decls }); }
	css(classes: string[]): Promise<string | null> { return this.#ask({ t: "css", classes }); }
	close() { this.#proc.kill(); }
}
