/** Checks and tidying wait here while the user is working, so nothing slows the loop. They run after a minute without speech or
 *  edits, or as soon as he says he's done. If he starts again mid-check, the check is aborted and waits for the next quiet spell. */
export type Task = (signal: AbortSignal) => unknown;
const QUIET = Number(process.env.RIFF_QUIET ?? 60_000);

export class Quiet {
	#tasks = new Map<string, Task>(); #timer?: Timer; #running?: AbortController;
	constructor(private busy: () => boolean) {}
	/** The latest task for a key replaces an earlier one. */
	add(key: string, task: Task) { this.#tasks.set(key, task); this.#arm(); }
	/** He did something: stop checking and start the clock again. */
	touch() { this.#running?.abort(); this.#arm(); }
	#arm() { clearTimeout(this.#timer); if (this.#tasks.size) { this.#timer = setTimeout(() => void this.now(), QUIET); this.#timer.unref(); } }
	async now() {
		if (this.#running || !this.#tasks.size) return;
		if (this.busy()) { this.#timer = setTimeout(() => void this.now(), Math.min(QUIET, 500)); return; }
		clearTimeout(this.#timer);
		const run = this.#running = new AbortController();
		for (const [key, task] of [...this.#tasks]) {
			if (run.signal.aborted) break;
			this.#tasks.delete(key);
			try { await task(run.signal); } catch (e) { if (!run.signal.aborted) console.warn(`${key}:`, (e as Error).message); }
			if (run.signal.aborted && !this.#tasks.has(key)) this.#tasks.set(key, task);
		}
		this.#running = undefined;
		this.#arm();
	}
}
