// Plays Riff's voice. Needs only Web Audio, so it works in a page, an extension page or an offscreen document.
// Playing through Web Audio (not speechSynthesis) also gives Chrome's echo canceller an exact copy of what to remove from the microphone.
const RATE = 24000;

export class Player {
	#ctx?: AudioContext; #gain?: GainNode; #meter?: AnalyserNode; #playing = new Set<AudioBufferSourceNode>(); #at = 0; #id = 0; #held = false; #wave = new Float32Array(256);
	/** `started` is called when the first sound of a message leaves the speakers, with how many ms the speakers lag. */
	constructor(private readonly started: (id: number, latency: number) => void = () => {}) {}

	/** Opening the audio device takes a moment, so do it early, from a click or key press. */
	unlock() {
		if (!this.#ctx) {
			this.#ctx = new AudioContext({ sampleRate: RATE, latencyHint: "interactive" });
			this.#gain = this.#ctx.createGain(); this.#meter = this.#ctx.createAnalyser(); this.#meter.fftSize = 256;
			this.#gain.connect(this.#meter).connect(this.#ctx.destination);
		}
		if (this.#ctx.state === "suspended" && !this.#held) void this.#ctx.resume();
		return this.#ctx;
	}
	/** One message from the server: a 4-byte id, then 16-bit mono at 24 kHz. */
	play(data: ArrayBuffer) {
		const ctx = this.unlock(), id = new DataView(data).getUint32(0, true), pcm = new Int16Array(data, 4), now = ctx.currentTime;
		if (!pcm.length) return;
		const buffer = ctx.createBuffer(1, pcm.length, RATE), to = buffer.getChannelData(0), node = ctx.createBufferSource();
		for (let i = 0; i < pcm.length; i++) to[i] = pcm[i] / 32768;
		if (this.#at < now) { this.#at = now + .02; this.#gain!.gain.cancelScheduledValues(now); this.#gain!.gain.setValueAtTime(1, now); }
		if (id !== this.#id) { const lag = (ctx.outputLatency || ctx.baseLatency || 0) * 1000; this.#id = id; setTimeout(() => this.started(id, lag), (this.#at - now) * 1000 + lag); }
		node.buffer = buffer; node.connect(this.#gain!); node.start(this.#at);
		this.#at += buffer.duration;
		this.#playing.add(node); node.onended = () => this.#playing.delete(node);
	}
	/** Something was heard that may be speech. Pause at once, without losing a word if it wasn't. The pause is also what tells
	 *  a person from Riff's own echo: an echo stops when Riff does. */
	hold() {
		if (!this.#ctx || this.#held || !this.#playing.size) return;
		this.#held = true;
		this.#fade(0);
		setTimeout(() => { if (this.#held) void this.#ctx!.suspend(); }, 20);
	}
	go() {
		if (!this.#held) return;
		this.#held = false;
		void this.#ctx!.resume().then(() => this.#fade(1));
	}
	quiet() {
		globalThis.speechSynthesis?.cancel();
		if (!this.#ctx) return;
		this.#fade(0);
		for (const n of this.#playing) n.stop(this.#ctx.currentTime + (this.#held ? 0 : .02));
		this.#playing.clear(); this.#at = 0;
		if (this.#held) { this.#held = false; void this.#ctx.resume(); }
	}
	#fade(to: number) { const g = this.#gain!.gain, t = this.#ctx!.currentTime; g.cancelScheduledValues(t); g.setTargetAtTime(to, t, .004); }
	/** The browser's own voice, for when the server has none. */
	speak(id: number, text: string) {
		const say = new SpeechSynthesisUtterance(text), voices = speechSynthesis.getVoices().filter(v => v.lang.startsWith("en"));
		say.voice = voices.find(v => /premium|enhanced|siri/i.test(v.name)) ?? voices.find(v => /samantha/i.test(v.name)) ?? voices.find(v => v.default) ?? null;
		say.onstart = () => this.started(id, 60);
		speechSynthesis.speak(say);
	}
	/** 0 to 1: how loud Riff is right now. */
	get level() {
		if (!this.#playing.size) return 0;
		this.#meter!.getFloatTimeDomainData(this.#wave);
		return Math.min(1, Math.sqrt(this.#wave.reduce((a, v) => a + v * v, 0) / this.#wave.length) * 5);
	}
}
