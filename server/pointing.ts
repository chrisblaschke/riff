// What the mouse was doing while they talked: hovers, pinned things, gestures and edits by hand, on the recording's clock.
export type Point = { at: number; to?: number; id: string; what: string; as: "over" | "pinned" | "gesture" | "hand"; live?: boolean; clock?: number };
const RATE = 16000, ms = (n: number) => n * RATE / 1000;

export class Pointing {
	#trail: Point[] = []; #pin?: Point;
	hover(at: number, id: string, what: string) { this.#add({ at, id, what: what.slice(0, 700), as: "over" }); }
	pin(at: number, id: string, what: string) { this.#pin = id ? { at, id, what: what.slice(0, 2400), as: "pinned" } : undefined; }
	/** Same id while the gesture is still going, so the newest reading replaces the last. */
	gesture(p: Omit<Point, "as">) {
		const was = this.#trail.find(x => x.as === "gesture" && x.id === p.id), now: Point = { ...p, what: p.what.slice(0, 1600), as: "gesture" };
		if (was) Object.assign(was, now, { clock: performance.now() }); else this.#add(now);
	}
	hand(at: number, text: string) { this.#add({ at, id: "", what: text.replace(/\s+/g, " ").slice(0, 300), as: "hand" }); }
	forget() { this.#trail = []; this.#pin = undefined; }
	drop(id: string) { this.#trail = this.#trail.filter(p => p.as !== "gesture" || p.id !== id); }
	#add(p: Point) { p.clock = performance.now(); this.#trail.push(p); if (this.#trail.length > 200) this.#trail.splice(0, 60); }

	/** What they mean by "this" right now. */
	get target() { return this.#pin ?? this.#trail.findLast(p => p.as === "over"); }

	/** Lines for Astra covering one recording. Gestures from the few seconds before count: people point, then speak. */
	text(start: number, end: number, typed = false, heard = end): string {
		// The recording's clock stops with the microphone, so how recent something is goes by the real one.
		const oldest = performance.now() - (end - start) / RATE * 1000 - (typed ? 25_000 : 6000);
		const near = this.#trail, shapes = near.filter(p => p.as === "gesture");
		// What the mouse crossed while drawing a shape isn't something they pointed at.
		const hovers = near.filter(p => p.as === "over" && p.at <= heard && !shapes.some(g => p.at >= g.at && p.at <= (g.to ?? g.at))), before = hovers.filter(p => p.at <= start).at(-1);
		const during = hovers.filter((p, i) => p.at > start && (i === hovers.length - 1 || hovers[i + 1].at - p.at > ms(120))).slice(-8);
		const acts = near.filter(p => p.as !== "over" && p.clock! > oldest).slice(-6);
		const until = (p: Point) => Math.min(heard, hovers[hovers.findIndex(h => h.id === p.id && h.clock === p.clock) + 1]?.at ?? heard);
		const at = (n: number) => ((n - start) / RATE).toFixed(1).replace("-0.0", "0.0");
		const rows = [...(before ? [{ ...before, at: start }] : []), ...during, ...acts].sort((a, b) => a.at - b.at).map(p =>
			p.as === "over" ? `${at(p.at)}s to ${at(until(p))}s over @${p.id} ${p.what}` : p.as === "hand" ? `${at(p.at)}s ALREADY DONE by hand: ${p.what}` : `${at(p.at)}s to ${p.live ? "now, still going" : at(p.to ?? p.at) + "s"} ${p.what}`);
		return [...(this.#pin ? [`PINNED ${this.#pin.what}`] : []), ...rows].join("\n");
	}
}
