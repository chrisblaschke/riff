// Send 20 ms of 16 kHz mono at a time, silence included, so the server always knows how long a pause was.
registerProcessor("mic", class extends AudioWorkletProcessor {
	buf = new Int16Array(320); n = 0; sum = 0;
	process([[ch]]) {
		if (!ch) return true;
		for (const s of ch) {
			const v = Math.max(-1, Math.min(1, s));
			this.buf[this.n++] = v * 32767; this.sum += v * v;
			if (this.n === 320) {
				this.port.postMessage({ pcm: this.buf.buffer, level: Math.sqrt(this.sum / 320) }, [this.buf.buffer]);
				this.buf = new Int16Array(320); this.n = 0; this.sum = 0;
			}
		}
		return true;
	}
});
