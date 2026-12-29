// What's in his open Chrome tabs, from Riff's extension (client/extension/list.ts), which reads each page itself. Only while Riff listens.
import { effect, lasting, submits, type List } from "./list.ts";
import type { Step } from "./plan.ts";

type Item = { id: string; n: string; [key: string]: unknown };
type Tab = { title: string; url: string; front?: boolean; asleep?: boolean; items: Map<string, Item> };

export class Tabs {
	#send?: (m: object) => void; #close?: () => void; #list?: List; #on = false; #id = 0;
	/** Goes up with each session and each connection. The extension sends it back, so what it sent for an earlier one is dropped. */ #run = 0;
	#tabs = new Map<number, Tab>(); #waiting = new Map<number, (r: any) => void>();
	use(list: List) { this.#list = list; for (const id of this.#tabs.keys()) this.#show(id); }
	/** The extension connected. Only one browser at a time: the one before is told to stop, then closed. */
	connect(send: (m: object) => void, close = () => {}) {
		const old = this.#send, end = this.#close;
		this.#forget(); this.#send = send; this.#close = close;
		old?.({ type: "tabs", on: false }); end?.();
		this.#tell();
		return {
			receive: (m: any) => { if (this.#send === send) this.#receive(m); },
			gone: () => { if (this.#send === send) { this.#send = this.#close = undefined; this.#forget(); } },
		};
	}
	/** Pages are read from when he starts talking to Riff until he ends it. */
	listen(on: boolean) { if (on === this.#on) return; this.#on = on; this.#forget(); this.#tell(); }
	#tell() { this.#run++; this.#send?.({ type: "tabs", on: this.#on, run: this.#run }); }
	#forget() { this.#tabs.clear(); this.#list?.clear("page "); for (const f of this.#waiting.values()) f({ error: "Chrome went away." }); }
	#receive(m: any) {
		if (!this.#on || m?.run !== this.#run) return;
		if (m.type === "did") return void this.#waiting.get(m.id)?.(m);
		if (m.type === "front") return this.#front(m.tab);
		if (m.type !== "tab" || !Number.isSafeInteger(m.tab)) return;
		if (m.gone) { this.#tabs.delete(m.tab); return void this.#list?.set("page " + m.tab, null); }
		let t = this.#tabs.get(m.tab);
		if (!t || m.all) this.#tabs.set(m.tab, t = { title: "", url: "", items: new Map() });
		for (const k of ["title", "url", "front", "asleep"] as const) if (k in m) (t as any)[k] = m[k];
		if (m.front) this.#front(m.tab);
		// Only what's different since the last time.
		for (const id of m.dropped ?? []) t.items.delete(id);
		for (const i of m.items ?? []) if (typeof i?.id === "string" && typeof i.n === "string") t.items.set(i.id, i);
		this.#show(m.tab);
	}
	/** The tab he's looking at, or none. */
	#front(tab?: number) { for (const [id, t] of this.#tabs) if (!!t.front !== (id === tab)) { t.front = id === tab; this.#show(id); } }
	#show(id: number) { const t = this.#tabs.get(id)!; this.#list?.set("page " + id, { app: "Google Chrome", title: t.title, path: URL.parse(t.url)?.pathname, front: t.front, controls: [...t.items.values()] }); }
	get lines() { return [...this.#tabs.values()].map(t => ({ title: t.title, url: t.url, asleep: t.asleep, items: t.items.size })); }

	/** Presses something in a page without showing it. Anything that could last needs his click, which only the Mac's own controls can ask for. */
	async press(step: Step, signal: AbortSignal): Promise<{ status: string; why?: string; changed?: string[] }> {
		const [, tab] = /^w(\d+)-/.exec(String(step.on)) ?? [], t = this.#tabs.get(+tab!), item = t?.items.get(String(step.on));
		if (!t || !item || !this.#send) return { status: "failed", why: "That isn't in the page any more. Look again." };
		const peek = step.act === "peek", set = step.act === "set"; if (!peek && !set && step.act !== "click" && step.act !== "press") return { status: "failed", why: "In a tab that isn't on the screen, only click, peek and set work. Switch to the tab for anything else." };
		// A click in the middle of a slider would move it there.
		if (set !== (item.r === "Slider")) return { status: "failed", why: set ? "That isn't a slider." : "That's a slider. Use set with a value." };
		if (set) {
			// Compared as the model sees them, cut short and without the address.
			const same = (a: unknown, b: unknown) => String(a ?? "").slice(0, 50) === String(b ?? "").slice(0, 50);
			const twin = [...this.#tabs.values()].some(o => (o === t || same(o.title, t.title)) && [...o.items.values()].some(i => i !== item && i.r === "Slider" && i.n === item.n && !i.hidden && same(i.in, item.in)));
			if (twin) return { status: "failed", why: `Not moved: there's another ${JSON.stringify(item.n)} that looks the same. Ask which one he means.` };
		}
		const name = [item.n, item.of].filter(Boolean).join(" ");
		if (!peek && (step.risky || lasting.test(name) || item.submit || submits.test(item.n) && effect(item.n, "page", String(item.r ?? "")) !== "opens")) return { status: "failed", why: `${JSON.stringify(item.n)} may do something that can't be undone. Switch to its tab and click it there, where he can approve it.` };
		signal.throwIfAborted();
		const id = ++this.#id, { promise, resolve } = Promise.withResolvers<any>(), send = this.#send, run = this.#run;
		// Whatever of it is left to do in the page is dropped.
		const stop = () => { if (this.#send === send && this.#run === run) send({ type: "cancel", run, id, tab: +tab! }); resolve({}); }, timer = setTimeout(stop, 5000);
		this.#waiting.set(id, resolve); signal.addEventListener("abort", stop, { once: true });
		try {
			send({ run, type: set ? "set" : peek ? "peek" : "press", id, tab: +tab!, on: step.on, name: item.n, ...(set && { value: step.value, change: step.change }) });
			const r = await promise;
			return r.ok ? { status: "done", changed: r.changed } : r.error ? { status: "failed", why: String(r.error).slice(0, 200) } : { status: "couldn't confirm" };
		} finally { clearTimeout(timer); signal.removeEventListener("abort", stop); this.#waiting.delete(id); }
	}
}
