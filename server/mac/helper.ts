// His Mac's apps for a T3 agent (bin/riff-mac): the same hands, checks, Allow panel and Stop as when Riff works in them itself. Only for a job he
// gave it, only while Riff is listening, and what he says meanwhile comes before the next step.
import type { Control } from "./control.ts";
import { expand } from "./burst.ts";
import { isStep, markRisk, type Step, type View } from "./plan.ts";

type Ask = { thread?: unknown; action?: unknown; app?: unknown; window?: unknown; steps?: unknown; doing?: unknown; text?: unknown };
type Host = {
	/** He asked for fewer questions, so the app alone decides. */ few?: () => boolean;
	listening(): boolean;
	/** The run Riff gave this thread, while it's running. */
	job(thread: string): string | undefined;
	/** What it's doing, on the bar and beside Riff's cursor. */
	show(doing: string): void;
	say(words: string): void;
	/** What can be done now in any app or tab. */
	find(words: string, app?: string): string[];
	/** Only a click on the bar is a yes. */
	allow(question: string, signal: AbortSignal): Promise<boolean>;
};
const line = (s: unknown, max = 60) => typeof s === "string" ? s.replace(/[\p{C}\s]+/gu, " ").trim().slice(0, max) : "";

export class Helper {
	#allowed = new Set<string>(); #told = new Map<string, string[]>(); #active = ""; #quiet = 0; #view?: View; #busy = false;
	constructor(private control: Control, private host: Host) {}

	/** Something he said about the job. The agent hears it before anything else is done, which is sooner than T3 can pass it on. */
	tell(thread: string, words: string) {
		const run = this.host.job(thread); if (!run) return;
		this.#told.set(run, [...this.#told.get(run) ?? [], words.slice(0, 4000)].slice(-8));
		if (this.#told.size > 32) this.#told.delete(this.#told.keys().next().value!);
	}
	/** He said stop, pressed it, or the session ended. A job is called off a moment after the button, so nothing starts in between. */
	stop() { this.#allowed.clear(); this.#told.clear(); this.#view = undefined; this.#quiet = Date.now() + 600; this.control.stop(!!this.control.waiting); this.control.forget(); }

	get working() { return this.#busy; }
	discard() { this.control.discard(); }
	reply(id: number, reply: Record<string, any>) { this.control.reply(id, reply); }
	decision(token: string, allowed: boolean) { this.control.decision(token, allowed); }

	#refusal(thread: unknown): string | undefined {
		if (!this.host.listening()) return "Riff isn't on, so nothing can be done on his Mac. It stops with his session, and Control+Option+Space on the Mac starts one. Do what you can without it and tell him.";
		if (typeof thread !== "string" || !thread || !this.host.job(thread) && !this.#allowed.has(thread)) return "This thread doesn't have his Mac now: he said stop, the job is over, or he never gave it one. Don't work round this. If he asked you himself for something that needs it, `riff-mac ask \"what you'd do\"` puts it to him. A helper of the thread that has it passes that thread's ID with --thread.";
	}
	async handle(m: Ask, signal: AbortSignal): Promise<Record<string, unknown>> {
		if (this.#quiet > Date.now()) await Bun.sleep(this.#quiet - Date.now());
		if (m.action === "ask" && this.host.listening()) {
			const thread = m.thread, what = line(m.text, 140);
			if (typeof thread !== "string" || !thread || !what) throw new Error("Say what you'd do, from a T3 thread.");
			if (!await this.host.allow(`Let a T3 agent use your Mac to: ${what}?`, AbortSignal.any([signal, AbortSignal.timeout(110_000)]))) return { error: "He didn't allow it." };
			this.#allowed.add(thread); return { out: "He allowed it, until he says stop or ends the session." };
		}
		const no = this.#refusal(m.thread); if (no) return { error: no };
		if (this.#busy) return { error: "Another of your riff-mac commands is still running. Send one at a time." };
		const run = this.host.job(m.thread as string) ?? "allowed:" + m.thread;
		if (run !== this.#active) { this.#view = undefined; this.#active = run; }
		this.#busy = true;
		try {
			if (m.action === "windows") return { windows: await this.control.windows(signal), ...this.#words() };
			if (m.action === "find") return { controls: this.host.find(line(m.text, 200), line(m.app) || undefined), ...this.#words() };
			if (m.action === "say") { const words = line(m.text, 200); if (words) this.host.say(words); return { out: "He can see it.", ...this.#words() }; }
			if (m.action === "see") {
				const { app, window } = m;
				return { ...await this.#look({ ...(typeof app === "string" && app && { app }), ...(Number.isSafeInteger(window) && { window: window as number }) }, signal), ...this.#words() };
			}
			if (m.action === "do") return await this.#do(m, signal);
			throw new Error("Use see, find, windows, do, say or ask.");
		} finally { this.#busy = false; }
	}
	#words() { const said = this.#told.get(this.#active); this.#told.delete(this.#active); return said ? { said } : {}; }
	async #look(at: { app?: string; window?: number }, signal: AbortSignal) {
		const id = this.#view?.front.window?.id, v = await this.control.window(at.app || at.window !== undefined || id === undefined ? at : { window: id }, signal);
		if (v.front.window) this.#view = v;
		return { window: v.front.window, controls: v.front.controls, complete: v.front.complete, picture: v.pictures?.[0], ...(v.error && { unread: v.error }) };
	}
	async #do(m: Ask, signal: AbortSignal): Promise<Record<string, unknown>> {
		const steps = m.steps as Step[];
		if (!Array.isArray(steps) || !steps.length || steps.length > 60) throw new Error("Send 1 to 60 steps.");
		const bad = steps.findIndex(s => !isStep(s));
		if (bad >= 0) { const why = steps[bad] && typeof steps[bad] === "object" ? expand(steps[bad]) : undefined; throw new Error(`Nothing was done. Step ${bad} isn't valid${typeof why === "string" ? `: ${why}` : ". Use only the fields in riff-mac --help"}.`); }
		if (this.#told.has(this.#active)) return { status: "not started", outcomes: [], left: steps.length, ...this.#words() };
		// He may switch windows at any moment, so a step never goes to whichever happens to be in front.
		let at: { app?: string; window?: number } = { window: this.#view?.front.window?.id }, name = this.#view?.front.window?.app ?? "";
		for (const s of steps) {
			if (s.app || s.window !== undefined) { at = s.window !== undefined ? { window: s.window } : { app: s.app }; name = s.app ?? name; }
			else if (s.act !== "open" && s.act !== "switch") { if (at.app) s.app = at.app; else if (at.window !== undefined) s.window = at.window; else throw new Error("Nothing was done. Look first with riff-mac see APP, or give the steps an app."); }
			if (!this.host.few?.()) markRisk(s, name);
		}
		const before = this.#view, outcomes: object[] = []; let status = "done", i = 0, error: string | undefined;
		// A few at a time, so what he says lands between them.
		while (i < steps.length && status === "done") {
			const burst = steps.slice(i, i + 6).findIndex(s => s.act === "burst"), part = steps.slice(i, i + (burst === 0 ? 1 : burst > 0 ? burst : 6));
			this.host.show(line(m.doing) || line(part.find(s => s.what)?.what) || "Working in " + (name || "an app"));
			try {
				const r = await this.control.report(part, before, signal);
				for (const o of r.outcomes) outcomes.push({ ...o, step: i + o.step });
				i += part.length; status = r.status;
			} catch (e) { // his Stop, or no answer
				if (signal.aborted) throw e;
				status = "interrupted"; error = "That was cut off, so some of it may have happened. Look before doing any of it again.";
			}
			const no = this.#quiet > Date.now() ? "He said stop. Do nothing more on his Mac, and don't go on with the job." : this.#refusal(m.thread);
			if (no) return { status: "stopped", outcomes, error: no };
			// The Mac stopped, but not for him: he spoke to Riff, or kept using the app.
			if (status === "stopped") { status = "interrupted"; error ??= "That was cut off, but the job is still on. Look at what was done, then go on with the rest."; }
			if (this.#told.has(this.#active) && i < steps.length) { status = status === "done" ? "paused" : status; break; }
		}
		const old = new Set(before?.front.controls as unknown[] ?? []), last = steps.slice(0, Math.max(1, outcomes.length)).findLast(s => s.app || s.window !== undefined);
		const seen = await this.#look(last?.window !== undefined ? { window: last.window } : last?.app ? { app: last.app } : {}, signal).catch(() => undefined);
		return { status, outcomes, left: Math.max(0, steps.length - outcomes.length), ...(error && { error }), ...(seen && { ...seen, controls: undefined, changes: (seen.controls as unknown[] ?? []).filter(c => !old.has(c)) }), ...this.#words() };
	}
}

export async function macRequest(req: Request, helper?: Helper) {
	// As in agentRequest: nothing a browser can send.
	if (req.method !== "POST" || req.headers.has("origin") || req.headers.has("sec-fetch-site") || req.headers.get("x-riff-agent") !== "1" || req.headers.get("content-type") !== "application/json") return new Response("Use riff-mac", { status: 403 });
	const length = Number(req.headers.get("content-length"));
	if (!(length > 0 && length <= 128_000)) return new Response("Bad request size", { status: 413 });
	if (!helper) return Response.json({ error: "Riff on his Mac isn't connected." }, { status: 400 });
	try { return Response.json(await helper.handle(await req.json() as Ask, req.signal)); }
	catch (e) { return Response.json({ error: (e as Error).message }, { status: 400 }); }
}
