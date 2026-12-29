// How Riff answers. Everything it says or asks goes through here, so there is one voice, one queue, and one rule:
// the moment the person makes a sound, Riff stops.
import type { Option } from "./ops.ts";
import { RATE, speak } from "./pocket.ts";

export type Voice = "off" | "needed" | "chatty";
export type SayOptions = {
	/** Goes ahead of anything waiting, and is spoken even if the microphone is off. It still never talks over the person. */
	urgent?: boolean;
	/** Handle of the element it's about, to show the words there. */
	at?: string;
	/** Who is speaking, when it isn't Riff itself. Shown, not read out. */
	from?: string;
	/** For a question: what to say out loud instead of its text. An agent's words shouldn't come out of the speakers, where the
	 *  microphone could take them for the person's. */
	aloud?: string;
	/** For a question: withdraw it. */
	signal?: AbortSignal;
};
/** Something being said. Its text may still be growing. */
type Line = SayOptions & { id: number; own?: boolean; text: string; whole: boolean; said: number; t0: number; more?: () => void; question?: Question; shown?: boolean };
export type Question = SayOptions & { id: number; question: string; options: Option[]; layer?: number; done: (answer?: string, n?: number) => void; timer?: Timer };

const NEAR = 30_000, UNANSWERED = 10 * 60_000, sleep = (ms: number, signal: AbortSignal) => new Promise<void>(ok => {
	const t = setTimeout(ok, Math.max(0, ms));
	signal.addEventListener("abort", () => { clearTimeout(t); ok(); }, { once: true });
});

export class Speech {
	mode: Voice = "needed";
	/** Last time the microphone was on. Someone who is typing gets text back, not a voice. */
	heard = -Infinity;
	#count = 0; #queue: Line[] = []; #now?: { line: Line; stop: AbortController }; #until = 0; #last = ""; #hushed = false; #held = 0; #peak = 0; #steady = 0;
	#open?: Question; #waiting: Question[] = [];

	/** `play` sends audio to the one place that should make sound. `busy` is true while something the person asked for is underway. */
	constructor(private readonly send: (m: object) => void, private readonly play: (data: Uint8Array) => void = () => {}, private readonly busy = () => false) {}

	/** Speak and show a short message. Returns at once; messages are spoken in order. */
	say(text: string, opts: SayOptions = {}) { if (text.trim()) { this.#queue.push(this.#line(opts, text, true)); this.pump(); } }

	/** Ask something. Resolves with the chosen option's exact text, or with their own words if they answered differently.
	 *  `undefined` means dismissed or unanswered. Several questions are asked one at a time. */
	ask(question: string, options: string[] = [], opts: SayOptions = {}): Promise<string | undefined> {
		return new Promise(done => {
			const q: Question = { ...opts, id: ++this.#count, question, options: options.map(label => ({ label, ops: [], raw: "" })), done };
			if (opts.signal?.aborted) return done(undefined);
			opts.signal?.addEventListener("abort", () => { if (this.#open === q) this.close(q); else { this.#waiting = this.#waiting.filter(w => w !== q); done(undefined); } }, { once: true });
			this.#waiting.push(q);
			this.pump();
		});
	}

	// ---- Riff's own replies, streamed from Astra
	/** Start or continue a reply. Only ever pass text that extends what was passed before. */
	reply(line: Line | undefined, text: string, whole: boolean, at?: string) {
		if (!line) { line = this.#line({ at }, "", false); line.own = true; this.#queue.push(line); }
		if (line.whole) return line;
		line.text = text; line.whole = whole;
		this.#show(line);
		line.more?.();
		this.pump();
		return line;
	}
	/** Riff's own question goes in front of anyone else's, and replaces its previous one. */
	wonder(question: string, layer: number, at: string | undefined, done: Question["done"]) {
		if (this.#open?.layer !== undefined) this.close(this.#open);
		else if (this.#open) { this.#waiting.unshift(this.#open); this.#open = undefined; }
		const q: Question = { id: ++this.#count, question, options: [], layer, at, done };
		this.#put(q);
		return q;
	}
	offer(q: Question, options: Option[]) { if (this.#open === q) { q.options = options.slice(0, 4); this.#card(); } }

	hello() { this.#card(); }

	// ---- questions
	get open() { return this.#open; }
	/** Finish a question. No answer means it was dismissed. */
	close(q: Question, answer?: string, n?: number) {
		if (this.#open !== q) return;
		clearTimeout(q.timer);
		this.#open = undefined;
		if (this.#now?.line.question === q) this.#now.stop.abort(), this.send({ type: "quiet" });
		this.#queue = this.#queue.filter(l => l.question !== q);
		this.#card();
		q.done(answer, n);
		this.pump();
	}
	#put(q: Question) {
		this.#open = q;
		if (q.layer === undefined) q.timer ??= setTimeout(() => this.close(q), UNANSWERED);
		this.#card();
		const line = this.#line({ at: q.at, from: q.from, urgent: q.urgent }, q.aloud ?? q.question, true);
		line.question = q; line.shown = true; line.own = q.layer !== undefined;
		this.#queue.push(line);
		this.pump();
	}
	#card() { const q = this.#open; this.send(q ? { type: "ask", id: q.id, question: q.question, options: q.options.map(o => o.label), now: q.options.some(o => o.ops.length) ? q.options.findIndex(o => !o.ops.length) + 1 : 0, at: q.at, from: q.from } : { type: "ask", id: 0 }); }

	// ---- taking turns
	/** They made a sound that might be speech, so pause. Playback picks up where it was if it wasn't. */
	hold() { if (this.speaking && !this.#held) { this.#held = performance.now(); this.#peak = this.#steady = 0; this.send({ type: "hold" }); } }
	go() { if (!this.#held) return; this.#until += performance.now() - this.#held; this.#held = 0; this.send({ type: "go" }); }
	/** After the pause, is this still going? An echo is gone by then, even one that Chrome's canceller missed, so only a voice that
	 *  carries on counts. They don't notice the wait: Riff went quiet at the first sound. */
	person(level: number) {
		if (!this.#held) return true;
		this.#peak = Math.max(this.#peak, level);
		if (performance.now() - this.#held > this.latency + 150 && level > this.#peak * .3) this.#steady++;
		return this.#steady >= 2;
	}
	/** How long the browser's speakers lag behind, in ms. */
	latency = 60;
	get held() { return this.#held > 0; }
	/** They're talking. Riff's own words are dropped; messages from others wait. */
	interrupt() {
		this.#hushed = true; this.#held = 0;
		const now = this.#now;
		this.#queue = this.#queue.filter(l => !l.own);
		if (!now) return;
		now.stop.abort(); now.line.whole = true; this.#until = 0;
		this.send({ type: "quiet" });
	}
	/** They've stopped. */
	resume() { this.#hushed = false; this.pump(); }
	get speaking() { return this.#held > 0 || performance.now() < this.#until; }
	/** What the microphone may have picked up from the speakers in the last moment. */
	get echo() { return this.#held || performance.now() < this.#until + 500 ? this.#last : undefined; }
	setMode(mode: string) {
		if (mode !== "off" && mode !== "needed" && mode !== "chatty") return;
		this.mode = mode;
		if (mode === "off" && this.#now) { this.#now.stop.abort(); this.#until = this.#held = 0; this.send({ type: "quiet" }); }
		this.send({ type: "voice", mode });
	}
	/** Playback started in the browser: how long from Astra's first words to sound. */
	sounded(id: number, latency = 60) { this.latency = Math.min(400, Math.max(0, latency || 0)); if (this.#now?.line.id === id) { const ms = Math.round(performance.now() - this.#now.line.t0); console.log(JSON.stringify({ said: this.#now.line.text.trim(), firstWordToSound: ms })); this.send({ type: "timing", voice: ms }); } }

	#line(opts: SayOptions, text: string, whole: boolean): Line { return { ...opts, id: ++this.#count, text, whole, said: 0, t0: performance.now() }; }
	#show(l: Line) { if (l.question) return; l.shown = true; this.send({ type: "say", id: l.id, text: l.text.trim(), at: l.at, from: l.from, whole: l.whole }); }

	/** Say the next thing if it's a good moment. Called whenever something might have changed. */
	pump() {
		if (this.#hushed || this.#now) return;
		const ours = this.#queue.find(l => l.own), free = !this.busy();
		const line = ours ?? this.#queue.find(l => l.urgent) ?? (free ? this.#queue[0] : undefined);
		if (!line) {
			if (free && !this.#open && this.#waiting.length) this.#put(this.#waiting.shift()!);
			return;
		}
		this.#queue = this.#queue.filter(l => l !== line);
		const stop = new AbortController();
		this.#now = { line, stop };
		void this.#utter(line, stop.signal).catch(e => console.warn("voice:", (e as Error).message)).finally(() => { this.#now = undefined; this.pump(); });
	}

	async #utter(l: Line, signal: AbortSignal) {
		if (!l.shown) this.#show(l);
		if (this.mode === "off" || (this.mode === "needed" && !l.urgent && performance.now() - this.heard > NEAR)) {
			while (!l.whole && !signal.aborted) await new Promise<void>(ok => { l.more = ok; signal.addEventListener("abort", () => ok(), { once: true }); });
			if (!l.own && !l.question) await sleep(1200 + l.text.length * 45, signal); // long enough to read before the next one
			return;
		}
		while (!signal.aborted) {
			const rest = l.text.slice(l.said), end = l.whole ? rest.length : /[.!?…]["”']?(?=\s)|\n/.exec(rest);
			const cut = typeof end === "number" ? end : end ? end.index + end[0].length : 0;
			if (!cut) {
				if (l.whole) break;
				await new Promise<void>(ok => { l.more = ok; signal.addEventListener("abort", () => ok(), { once: true }); });
				continue;
			}
			l.said += cut;
			if (rest.slice(0, cut).trim()) await this.#sound(l, rest.slice(0, cut).trim(), signal);
		}
		while (!signal.aborted && this.speaking) await sleep(Math.max(40, this.#until - performance.now()), signal);
		await sleep(120, signal);
	}
	async #sound(l: Line, text: string, signal: AbortSignal) {
		const lasts = (ms: number) => { this.#last = l.text.trim(); this.#until = Math.max(performance.now() + 60, this.#until) + ms; };
		let any = false;
		try {
			for await (const pcm of speak(text, signal)) {
				if (signal.aborted) return;
				const data = new Uint8Array(4 + pcm.byteLength);
				new DataView(data.buffer).setUint32(0, l.id, true);
				data.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 4);
				this.play(data);
				lasts(pcm.length / RATE * 1000); any = true;
			}
		} catch (e) {
			if (signal.aborted) return;
			console.warn("voice:", (e as Error).message);
			// The browser's own voice is worse, but better than silence.
			if (!any) { this.send({ type: "speak", id: l.id, text }); lasts(400 + text.length * 65); }
		}
	}
}
