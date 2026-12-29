import { appList } from "./apps.ts";
import { submits, type List } from "./list.ts";
import { allowance, expand } from "./burst.ts";
import { isStep, type Input, type Step, type View } from "./plan.ts";

type Outcome = { status: string; step: number; why?: string; needsFront?: boolean; changed?: string[]; approval?: string; choices?: unknown; /** How much of a burst was sent. */ did?: number };
export type Report = { status: string; choices?: unknown; outcomes?: Outcome[]; left?: number };
export type Result = "done" | "stale" | "stopped" | "failed" | "couldn't confirm" | "missing app" | { choices: string[] } | { verify: Step; before?: View };

// Bind the label in the planner's snapshot, not a newer push that could
// have relabelled the same AX element. The planner can't forge this field.
function withLabel(step: Step, view?: View, points: Input["points"] = [], list?: List) {
	const id = step.act === "drag" ? step.from : step.on;
	if (typeof id !== "string" || !/^k\d+$/.test(id)) return step;
	const lines = [...(Array.isArray(view?.front?.controls) ? view.front.controls : []), ...points.map(p => p.at?.control)];
	for (const line of lines) {
		if (typeof line !== "string" || !line.startsWith(id + " ")) continue;
		const name = /^k\d+ \w+ "(.+?)"(?: =".*")? \[-?\d+,-?\d+ /.exec(line)?.[1];
		if (name) return { ...step, expect: name };
	}
	const name = list?.label(id);
	return name ? { ...step, expect: name } : step;
}

/** What the app wants and a model forgets: hovering takes the real pointer, and "text field" is textField. */
function plainly(step: Step) {
	const s: any = { ...step, ...(step.act === "hover" && { front: true }) };
	for (const k of ["on", "from", "to"]) if (typeof s[k]?.role === "string") s[k] = { ...s[k], role: s[k].role.replace(/^AX|[\s_-]/g, "") };
	return (expand(s) ?? s) as Step;
}

/** Something the extension listed, by its own ID. */
const inPage = (s: Step) => typeof s.on === "string" && /^w\d+-\d+(?:\.\d+)?$/.test(s.on);

/** Only this adapter makes calls. The planner supplies steps, never messages or tokens. */
export class Control {
	/** Shared, as an agent's hands (helper.ts) have a Control of their own on the same connection. */
	static #id = 0;
	#pending = new Map<number, { message: string; finish: (value?: any) => void }>();
	#approval?: { token: string; finish: (yes: boolean) => void };
	#latest = -1;
	#arrived = new WeakMap<object, number>();
	#seen = -Infinity;
	get age() { return performance.now() - this.#seen; }
	get current() { return this.age < 5000 ? this.view : undefined; }
	view?: View;
	constructor(private send: (frame: { type: "call"; id: number; call: { message: string } }) => void, private record: (entry: object) => void, private say: (words: string) => void,
		/** What can be done now, with where each thing is. */ private list?: List, /** Presses something in a web page that isn't on the screen. */ private press?: (step: Step, signal: AbortSignal) => Promise<{ status: string; why?: string; changed?: string[] }>) {}
	get waiting() { return !!this.#approval; }
	forget() { this.#latest = -1; this.view = undefined; this.#seen = -Infinity; }
	push(view: View) {
		if (view.n !== undefined && view.n <= this.#latest) return;
		if (view.n !== undefined) this.#latest = view.n;
		// Only the pointer display is sent every time. Keep unchanged displays
		// in their original coordinate systems, within the app's 30s lifetime.
		const pictures = Array.isArray(view.pictures) ? view.pictures.filter(p => p && typeof p === "object") : [];
		const now = performance.now();
		this.#seen = now - Math.max(0, Number(view.ago) || 0);
		for (const pic of pictures) this.#arrived.set(pic, this.#seen);
		for (const pic of this.view?.pictures ?? []) {
			if (pic.display === undefined || pictures.some(p => p.display === pic.display)) continue;
			if (now - (this.#arrived.get(pic) ?? -Infinity) < 28_000) pictures.push(pic);
		}
		this.view = { ...view, pictures };
	}
	reply(id: number, reply: unknown) { this.#pending.get(id)?.finish(reply); }
	decision(token: string, yes: boolean) { if (this.#approval && this.#approval.token === token) this.#approval.finish(yes); }
	stop(force = false) {
		if (force || [...this.#pending.values()].some(p => /^(?:do|note|clear)$/.test(p.message))) this.#post({ message: "stop" });
		this.discard();
	}
	discard() {
		this.#approval?.finish(false);
		for (const p of this.#pending.values()) p.finish();
	}
	clearDrawings() { this.#post({ message: "clear" }); }
	ready() { this.#post({ message: "ready" }); }
	sync() { this.#post({ message: "status" }); }
	#post(call: { message: string }) { this.send({ type: "call", id: ++Control.#id, call }); }
	#call(call: { message: string; [key: string]: unknown }, signal: AbortSignal, ms = 25_000) {
		signal.throwIfAborted();
		const id = ++Control.#id;
		return new Promise<any>((ok, no) => {
			const finish = (value?: unknown) => {
				this.#pending.delete(id); clearTimeout(timer); signal.removeEventListener("abort", abort);
				if (value) ok(value); else no(new Error("Mac call interrupted"));
			};
			const abort = () => finish();
			const timer = setTimeout(() => { if (/^(?:do|note)$/.test(call.message)) this.#post({ message: "stop" }); finish(); }, ms);
			this.#pending.set(id, { message: call.message, finish });
			signal.addEventListener("abort", abort, { once: true });
			this.send({ type: "call", id, call });
		});
	}

	/** Even a push delivered after the reply can have been captured while
	 * the step was running. Only reads requested after the reply are causal.
	 * Don't merge cached displays or let another push replace this readback. */
	async fresh(signal: AbortSignal): Promise<View> {
		signal.throwIfAborted();
		const [front, look] = await Promise.all([
			this.#call({ message: "see" }, signal),
			this.#call({ message: "look", maxWidth: 1600 }, signal),
		]);
		signal.throwIfAborted();
		const pictures = Array.isArray(look.pictures) ? look.pictures :
			look.picture && look.jpeg && look.window && look.window.id === front.window?.id ? [look] : [];
		return { front, pictures };
	}
	// A routing-only read. Never use it to renew AX controls, picture
	// timestamps or the five-second clock of a pushed view.
	async pageFront(signal: AbortSignal): Promise<View | undefined> {
		const bounded = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
		const front = await this.#call({ message: "see", address: true }, bounded).catch(() => undefined);
		return front?.window ? { front } : undefined;
	}
	/** Riff's own bar. Without a display it goes where his pointer is, and follows. */
	async bar(display: number | undefined, signal: AbortSignal): Promise<string | undefined> {
		const r = await this.#call({ message: "bar", show: true, ...display !== undefined && { display } }, signal);
		return r.status === "done" ? undefined : String(r.error ?? "it didn't move").slice(0, 200);
	}
	async windows(signal: AbortSignal) {
		const r = await this.#call({ message: "windows" }, signal);
		return Array.isArray(r.windows) ? r.windows.slice(0, 60).map(({ id, app, title }: any) => ({ id, app, title })) : [];
	}
	/** Why it couldn't be drawn, if it couldn't. The Mac first checks that each control is really there to be seen. */
	async draw(marks: object[], signal: AbortSignal): Promise<string | undefined> {
		const steps = marks.some((m: any) => m?.then || m?.on?.menu);
		const r = await this.#call({ message: "draw", marks, seconds: steps ? 30 : 10 }, signal);
		return r.drawn === marks.length ? undefined : String(r.error ?? "The Mac couldn't draw it.").slice(0, 300);
	}
	/** Words written beside things, in the page's empty space. A note about something out of view scrolls there once he has read the others. `fresh` starts over: it takes down what was up. Without it they go on from the last ones, unless he has scrolled away. */
	async note(marks: object[], quick: boolean, fresh: boolean, signal: AbortSignal): Promise<{ drawn: number; error?: string }> {
		const r = await this.#call({ message: "note", marks, quick, ...fresh && { fresh } }, signal, 60_000);
		return { drawn: Number(r.drawn) || 0, ...r.error && { error: String(r.error).slice(0, 600) } };
	}
	/** Takes the notes down once he has had time to read them. */
	async finishNotes(quick: boolean, signal: AbortSignal) { await this.#call({ message: "clear", read: true, quick }, signal).catch(() => {}); signal.throwIfAborted(); }
	/** Everything in a window, scrolled out of view or not. */
	async whole(at: { app?: string; window?: number }, signal: AbortSignal) { return await this.#call({ message: "list", ...at }, signal) as Record<string, any>; }
	/** The second listen, which can still say it wasn't him. His click isn't acted on before that's in. */
	heard?: Promise<unknown>;
	#panel(token: string, signal: AbortSignal) {
		return new Promise<boolean>(ok => {
			const finish = (yes: boolean) => {
				clearTimeout(timer); signal.removeEventListener("abort", abort); this.#approval = undefined; ok(yes);
			};
			const abort = () => finish(false), timer = setTimeout(() => { this.say("You didn’t click Allow, so I left that alone."); abort(); }, 115_000);
			this.#approval = { token, finish };
			signal.addEventListener("abort", abort, { once: true });
			this.say("That needs your click. Allow is at the bottom of the screen.");
		});
	}

	#edited?: View;
	/** Something to deal with that wasn't on the screen the plan was made from, such as a question or a warning. */
	async #surprise(view: View, on: any, signal: AbortSignal) {
		const lines = (v?: { controls?: unknown }) => (Array.isArray(v?.controls) ? v.controls : []).flatMap(l => typeof l === "string" ? /^k\d+ (?:button|checkBox|radioButton|switch|sheet|dialog|link|alert) "[^"]+"/i.exec(l)?.[0].replace(/^k\d+ /, "") ?? [] : []);
		const now = await this.#call({ message: "see" }, signal).catch(() => undefined), was = new Set(lines(view.front));
		return now?.controls && lines(now).find(l => !was.has(l) && !(on?.find && l.toLowerCase().includes(String(on.find).toLowerCase()))); // what it was told to look for is no surprise
	}
	async run(steps: Step[], signal: AbortSignal, early = false, view = this.view, points?: Input["points"]): Promise<Result> {
		if (!steps.length || !steps.every(isStep) || steps.length > 12) return "failed";
		if (steps.some(inPage)) {
			for (const s of steps) {
				if (!inPage(s)) { const r = await this.run([s], signal, early, view, points); if (r !== "done") return r; continue; }
				const r = await this.press?.(s, signal) ?? { status: "failed", why: "Chrome isn't connected." }; signal.throwIfAborted();
				this.record({ step: s, ...r }); if (r.status !== "done") return r.status === "couldn't confirm" ? r.status : "stale";
			}
			return "done";
		}
		const slide = steps.find(s => s.act === "set"); if (slide) { this.record({ step: slide, status: "failed", why: "set only works on a slider with a w id. Look in controls for one, or use its keys." }); return "stale"; }
		steps = steps.map(s => withLabel(plainly(s), view, points, this.list)).map(s => s.act === "command" ? { ...s, thread: this.list?.thread(s.app) } : s);
		// Ids outlive the window they came from, so one from an earlier screen could still land somewhere he isn't looking.
		const ids = new Set([view, this.view].flatMap(v => Array.isArray(v?.front?.controls) ? v.front.controls : []).concat(points?.map(p => p.at?.control) ?? []).map(l => typeof l === "string" && /^k\d+/.exec(l)?.[0]));
		const gone = view?.front?.complete === true && ids.size ? steps.find(s => [s.on, s.from, s.to].some(x => typeof x === "string" && /^k\d+$/.test(x) && !ids.has(x) && this.list?.label(x) === undefined)) : undefined;
		if (gone) { this.record({ step: gone, status: "failed", why: "That control isn't on the screen now." }); return "stale"; }
		let approved: string | undefined;
		for (let i = 0; i < steps.length;) {
			// One token, one exact step, once. Don't carry an approval over into the tail of a batch.
			// What was typed may bring something up, so what hands it in goes separately, after a look.
			const hands = (s: Step) => !!s.risky || [s.expect, (s.on as any)?.find].some(x => typeof x === "string" && submits.test(x));
			let typed = !!view && this.#edited === view, next = i;
			for (; next < steps.length && !(typed && hands(steps[next]) && next > i); next++) typed ||= steps[next].act === "type";
			if (!approved && hands(steps[i]) && view && this.#edited === view) {
				const what = await this.#surprise(view, steps[i].on, signal); signal.throwIfAborted();
				if (what) { this.record({ step: steps[i], status: "failed", why: `Not done, because this has just come up: ${what}` }); return "stale"; }
			}
			const batch = approved ? [{ ...steps[i], approval: approved }] : steps.slice(i, next);
			const before = this.view;
			const ifBusy = early && !approved ? "continue" : "wait"; // his hand on the mouse pauses it, and only "stop" stops it
			const r: Report = await this.#call({ message: "do", steps: batch, ifBusy }, signal, allowance(batch));
			signal.throwIfAborted();
			if (r.status === "stopped") return "stopped";
			if (!Array.isArray(r.outcomes) || !r.outcomes.length || r.outcomes.length > batch.length) return "failed";
			let retry = false;
			for (const [index, o] of r.outcomes.entries()) {
				if (o.step !== index) return "failed";
				const step = steps[i];
				this.record({ step, status: o.status, why: o.why, did: o.did, needsFront: o.needsFront, changed: o.changed?.slice(0, 8) });
				if (o.status === "needs approval" && r.status === o.status && typeof o.approval === "string" && o.approval && !approved && !early && o === r.outcomes.at(-1)) {
					if (!await this.#panel(o.approval, signal)) return "stopped";
					await this.heard; signal.throwIfAborted();
					approved = o.approval; retry = true; break;
				}
				if (approved && o.status === "needs approval") return "couldn't confirm";
				if (o.status === "stopped") return o.status;
				if (o.status === "failed" && step.act === "open" && !approved && !step.risky) {
					const choices = appList(o.choices ?? r.choices).map(a => a.name);
					if (choices.length) return { choices };
					if (/find an app|no app (?:found|match)|not installed/i.test(o.why ?? "")) return "missing app";
				}
				if (o.status === "couldn't confirm") {
					// Clicking into the field he's already in changes nothing, and typing there is checked by itself.
					if (step.act === "click" && !approved && !step.risky && typeof step.on === "string" && [view, this.view].some(v => Array.isArray(v?.front?.controls) && v.front.controls.some((l: unknown) => typeof l === "string" && l.startsWith(`${step.on} textField `)))) { i++; retry = true; break; }
					return approved || step.risky ? o.status : { verify: step, before };
				}
				if (o.status !== "done") return o.status === "failed" && !approved && /changed since|gone|no longer have|read the window|new picture|fresh picture|stale/i.test(o.why ?? "") ? "stale" : "failed";
				i++; if (step.act === "type") this.#edited = view; else if (hands(step)) this.#edited = undefined; // handed in, so the screen is meant to change
			}
			if (retry) continue;
			if (r.status !== "done" || r.left || r.outcomes.length !== batch.length) return "failed";
			approved = undefined;
		}
		return "done";
	}
	/** One reading of one window, for an agent (helper.ts). Without either, the front one. */
	async window(at: { app?: string; window?: number }, signal: AbortSignal): Promise<View & { error?: string }> {
		const front = await this.#call({ message: "see", ...at, limit: 1500, ms: 1000 }, signal), id = front.window?.id, where = id !== undefined ? { window: id } : at;
		const look = "app" in where || "window" in where ? await this.#call({ message: "look", ...where, quality: 0.6 }, signal) : { error: front.error };
		return { front: front.error ? { controls: [], window: look.window } : front, pictures: look.jpeg ? [look] : [], ...(front.error && { error: String(front.error) }) };
	}
	/** Steps for an agent, which reads the outcomes itself. The same checks and the same Allow, for one exact step at a time. */
	async report(steps: Step[], view: View | undefined, signal: AbortSignal): Promise<Report & { outcomes: Outcome[] }> {
		steps = steps.map(s => withLabel(plainly(s), view, undefined, this.list)).map(s => s.act === "command" ? { ...s, thread: this.list?.thread(s.app) } : s);
		const outcomes: Outcome[] = [];
		if (steps.some(s => inPage(s) || s.act === "set")) {
			for (const [step, s] of steps.entries()) {
				const r = inPage(s) ? await this.press?.(s, signal) ?? { status: "failed", why: "Chrome isn't connected." } : s.act === "set" ? { status: "failed", why: "set only works on a slider with a w id." } : (await this.report([s], view, signal)).outcomes[0] ?? { status: "failed" };
				outcomes.push({ ...r, act: s.act, step } as Outcome); if (r.status !== "done") return { status: r.status, outcomes, left: steps.length - step - 1 };
			}
			return { status: "done", outcomes, left: 0 };
		}
		for (let approved: string | undefined; ;) {
			const i = outcomes.length, batch = approved ? [{ ...steps[i], approval: approved }] : steps.slice(i);
			const r: Report = await this.#call({ message: "do", steps: batch, ifBusy: "wait" }, signal, allowance(batch));
			for (const o of r.outcomes ?? []) outcomes.push({ ...o, step: i + o.step });
			const last = outcomes.at(-1);
			if (last?.status === "needs approval" && last.approval && !approved) {
				if (!await this.#panel(last.approval, signal)) { last.why = "He didn't allow it."; return { status: "not allowed", outcomes, left: steps.length - outcomes.length }; }
				approved = last.approval; outcomes.pop(); continue;
			}
			approved = undefined;
			if (r.status !== "done" || !r.outcomes?.length || outcomes.length >= steps.length) return { status: r.status ?? "failed", outcomes, left: steps.length - outcomes.length };
		}
	}
}
