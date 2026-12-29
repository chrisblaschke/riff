// Only fixed phase names, counts and times relative to the last voiced VAD frame.
// No event payloads, clock times, generation numbers or utterance IDs.
export class Timing {
	#events = new Map<string, number>();
	#logged = false;
	// Views arrive before the dip. Count the reasons for replacing or keeping an upload through that reset.
	#counts = new Map<string, number>();
	count(name: "newPixels" | "reusePixels" | "axChanged" | "timingOnly" | "stalePreview" | "noPreview") {
		this.#counts.set(name, (this.#counts.get(name) ?? 0) + 1);
	}
	constructor(private zero = performance.now()) {}
	dip(endedAt: number) {
		this.zero = endedAt;
		for (const name of this.#events.keys()) if (name !== "call" && name !== "see" && name !== "sent") this.#events.delete(name);
		this.mark("dip");
	}
	mark = (name: string) => {
		if (this.#logged) return;
		if (this.#events.has(name)) {
			if (name === "call" || name === "caption" || name === "sent") return;
			let n = 2;
			while (this.#events.has(name + n)) n++;
			name += n;
		}
		this.#events.set(name, performance.now());
	};
	finish(phase: "done" | "cancel", why = "") {
		if (this.#logged || !this.#events.size) return;
		this.mark(phase); this.#logged = true;
		const ms = [...this.#events].map(([k, t]) => k + "=" + Math.round(t - this.zero));
		console.info("mac ms", [...ms, ...[...this.#counts].map(([k, n]) => k + "=" + n)].join(" ") + (why && " why=" + why));
	}
}
