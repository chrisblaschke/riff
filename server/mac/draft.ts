import { ask, type Part } from "../astra.ts";

// Start just the model request. No Engine layer, parser, callbacks into the
// page, speech, or history until the winning turn explicitly adopts it.
// onText supplies cumulative text, so one string holds every complete line.
export function draft(system: string, parts: Part[], signal: AbortSignal, valid: () => boolean, asking = ask) {
	const stop = new AbortController();
	let buffered = "", sink: ((all: string) => void) | undefined, adopted = false;
	const discard = () => {
		signal.removeEventListener("abort", discard);
		if (!adopted) { stop.abort(); buffered = ""; }
	};
	signal.throwIfAborted();
	signal.addEventListener("abort", discard, { once: true });
	const pending = asking({ system, parts, effort: "low", signal: stop.signal, onText: all => {
		if (!stop.signal.aborted) { if (sink) sink(all); else buffered = all; }
	} });
	void pending.catch(() => {}); // may fail or be discarded before adoption
	const adopt: typeof ask = async input => {
		input.signal?.throwIfAborted();
		stop.signal.throwIfAborted();
		if (adopted) throw new Error("Page request already adopted");
		if (!valid()) { discard(); return asking(input); }
		adopted = true;
		signal.removeEventListener("abort", discard);
		input.signal?.addEventListener("abort", () => stop.abort(), { once: true });
		await Promise.resolve(); // let the caller bind the layer to the tab first
		input.signal?.throwIfAborted();
		sink = input.onText;
		if (buffered) sink?.(buffered);
		return pending;
	};
	return { adopt, discard };
}
export type Draft = ReturnType<typeof draft>;
