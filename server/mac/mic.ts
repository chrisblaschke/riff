import { hear, listening, type Hearing } from "../ears/index.ts";
import type { Speech } from "../speech.ts";
import { FRAME, Vad } from "../vad.ts";
import { guess, PAUSE, PREROLL } from "../guess.ts";

const LIMIT = 90_000 * 16;

export type Take = {
	audio: Int16Array; complete?: Int16Array; start: number; partial: boolean; endedAt: number;
	// A dip can start inference, but isn't authority to act. Resumed speech
	// withdraws the guess immediately, even before a fresh onset is detected.
	words?: Promise<Hearing | undefined>;
	signal: AbortSignal; final: Promise<void>; closed: boolean;
};

/** One listening session. All timestamps are on the incoming PCM sample clock. */
export class Mic {
	#vad?: Promise<Vad>;
	#ear?: ReturnType<typeof hear>;
	#release?: () => void;
	#pcm = new Int16Array(LIMIT + 15_000 * 16); // room for a 10 s trim and incoming audio
	#origin = 0; #end = 0; #fed = 0; #busy = false;
	#loud = 0; #quiet = 0; #start = 0; #voice = -Infinity; #speaking = false;
	#soft = 0; #lastSoft = -Infinity;
	#last?: { final: boolean; upTo: number; abort: AbortController; finish: () => void };
	#off = false; #progress = 0;
	/** How loud the room and his voice are, and until when any sound that stands out counts as his. */
	#room = 0; #his = 0; #sounds = 0; #upTo = 0;
	constructor(private speech: Speech, /** He started talking, this many ms after he last stopped, or Infinity if it can't join what he said before. Whether it does. */ private onset: (gap: number) => boolean, private take: (t: Take) => void,
		private fail: (why: "limit" | "overflow" | "stalled" | "detector") => void, private needQuiet = false,
		public onWords?: (h: Hearing) => void, private names?: () => string[]) { if (process.env.RIFF_EARS) this.#release = listening(); }
	get syncing() { return this.needQuiet; }
	get backlog() { return (this.#end - this.#fed) / 16; }
	get ms() { return this.#end / 16; }
	get speaking() { return this.#speaking; }
	/** The first dip can cut through a quiet consonant. By the time a reader wants the sound, more has usually
	 *  arrived. Give it as much of the real ending as we have, never past the closing pause and never waiting. */
	recording(t: Take) {
		if (t.complete || this.#last?.abort.signal !== t.signal || t.signal.aborted) return t.complete ?? t.audio;
		const to = Math.min(this.#end, this.#voice + PAUSE);
		return to <= this.#last.upTo ? t.audio : this.#pcm.slice(t.start * 16 - this.#origin, to - this.#origin);
	}
	/** A short listen after a visible Play action, from this same open mic. Never fetch earlier room audio. */
	async playback(after: number, signal: AbortSignal) {
		const end = after + 3000, giveUp = Date.now() + 5000;
		while (this.ms < end && !this.#off && !signal.aborted && Date.now() < giveUp) await Bun.sleep(50);
		signal.throwIfAborted();
		if (this.#off || this.#speaking || this.ms - after < 500 || after * 16 < this.#origin) return;
		const pcm = this.#pcm.slice(after * 16 - this.#origin, Math.min(this.#end, end * 16) - this.#origin);
		if (pcm.reduce((s, x) => s + x * x, 0) / pcm.length > Math.max(50, this.#room * .2) ** 2) return pcm;
	}
	/** He has said "it goes like this", so what comes next may be a hum or a beat, which the detector doesn't take for a voice. For a few seconds, loudness decides. */
	sounds() { if (this.#sounds > this.#fed) return; this.#sounds = this.#fed + 2500 * 16; this.#upTo = this.#fed + 15_000 * 16; }
	close() { if (this.#off) return; this.#off = true; this.#ear?.close(); this.#release?.(); this.#last?.abort.abort(); this.#pcm.fill(0); }

	push(pcm: Int16Array) {
		if (this.#off) return;
		if (this.#busy && performance.now() - this.#progress >= 3000) return this.fail("stalled");
		if (this.#end - this.#origin + pcm.length > this.#pcm.length) {
			const cut = 10_000 * 16;
			if (this.#fed < this.#origin + cut) return this.fail("overflow");
			this.#pcm.copyWithin(0, cut); this.#origin += cut;
		}
		this.#pcm.set(pcm, this.#end - this.#origin);
		this.#end += pcm.length;
		this.speech.heard = performance.now();
		if (!this.#busy) void this.#listen().catch(() => { if (!this.#off) this.fail("detector"); });
	}

	async #listen() {
		this.#busy = true; this.#progress = performance.now();
		const vad = await (this.#vad ??= Vad.create());
		while (!this.#off && this.#fed + FRAME <= this.#end) {
			const from = this.#fed - this.#origin, pcm = this.#pcm.slice(from, from + FRAME);
			const p = await vad.score(pcm);
			if (this.#off) return;
			this.#fed += FRAME; this.#progress = performance.now();
			if (this.needQuiet) {
				// Never take the suffix of a lost or overlong command for a
				// new one. Keep it out of pre-roll as well.
				this.#quiet = p < .1 ? this.#quiet + FRAME : 0;
				if (this.#quiet >= PAUSE) {
					this.#voice = this.#fed;
					this.needQuiet = false; this.#quiet = 0;
				}
				continue;
			}
			this.#frame(p, Math.sqrt(pcm.reduce((a, b) => a + b*b, 0) / FRAME));
		}
		this.#busy = false;
	}

	#frame(p: number, level: number) {
		const at = this.#fed, made = at < this.#sounds && at < this.#upTo, clear = p >= (this.#speaking ? .35 : .5);
		// Music in the room raises the threshold for non-speech sounds.
		if (clear) this.#his += (level - this.#his) * .1; else if (!made) this.#room = Math.max(level, this.#room * .985);
		const loud = clear || made && level > Math.max(this.#room * 2.5, this.#his * .2, 60);
		if (loud && made) this.#sounds = at + 1500 * 16;
		if (loud) {
			this.#loud += FRAME; this.#quiet = 0;
			if (this.#last?.final) { this.#last.abort.abort(); this.#last.final = false; }
		} else {
			this.#quiet += FRAME;
			if (this.#quiet > 2 * FRAME) this.#loud = 0;
			if (this.#quiet >= 4 * FRAME && this.speech.held) this.speech.go();
		}
		if (!this.#speaking) {
			// A quiet first word can take a second to become unmistakable speech.
			// Remember where it may have begun, but never let that start a turn.
			if (this.speech.echo) this.#lastSoft = -Infinity;
			else if (level && p >= .01) {
				if (at - this.#lastSoft > PREROLL) this.#soft = at - FRAME;
				this.#lastSoft = at;
			}
			if (this.#loud >= 2 * FRAME) this.speech.hold();
			if (this.#loud < (made ? 1 : 3) * FRAME || !this.speech.person(level)) return;
			this.#speaking = true;
			if (!this.onset(at - this.#start > LIMIT - 1000 * 16 ? Infinity : (at - this.#voice) / 16)) {
				const first = at - this.#loud;
				const soft = at - this.#lastSoft <= PREROLL && this.#soft < first - 3 * FRAME;
				const from = soft ? Math.max(first - 1200 * 16, this.#soft) : first;
				this.#start = Math.max(this.#origin, this.#voice, from - PREROLL);
				this.#ear?.close();
				this.#ear = hear(this.#start, h => this.onWords?.(h), this.names);
			}
			this.#lastSoft = -Infinity;
		}
		if (loud) this.#voice = at;
		// Don’t send a new request to Astra in every gap between beats.
		const between = made && this.#quiet < 480 * 16;
		const next = guess(p, between ? 0 : this.#quiet, at, this.#start, this.#last, undefined, LIMIT);
		if (next === "limit") return this.fail("limit"); // never commit a cut-off command
		const dip = next === "dip" && !this.#last?.final;
		if (!dip && !this.#last?.final) this.#ear?.push(this.#pcm, this.#origin, at);
		if (dip || next === "partial") {
			this.#last?.abort.abort();
			const abort = new AbortController(), gate = Promise.withResolvers<void>();
			const t: Take = { audio: this.#pcm.slice(this.#start - this.#origin, at - this.#origin), start: this.#start / 16,
				endedAt: performance.now() - (this.#end - this.#voice) / 16,
				partial: next === "partial", signal: abort.signal, final: gate.promise, closed: false };
			if (dip) t.words = this.#ear?.push(this.#pcm, this.#origin, at, abort.signal);
			abort.signal.addEventListener("abort", () => gate.resolve(), { once: true });
			this.#last = { final: !t.partial, upTo: at, abort, finish: () => {
				// A failed hearing gets another try. Use the real tail, including any soft final consonants after the dip.
				if (!t.partial) t.complete = this.#fed === t.start * 16 + t.audio.length ? t.audio : this.#pcm.slice(t.start * 16 - this.#origin, this.#fed - this.#origin);
				t.closed = true; gate.resolve();
			} };
			this.take(t);
		}
		if (!between && this.#quiet >= PAUSE) {
			this.#speaking = false;
			this.#last!.finish(); this.#last = undefined;
			this.speech.resume();
		}
	}
}
