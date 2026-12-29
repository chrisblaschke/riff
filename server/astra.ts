// GPT-6.3 Astra and its faster siblings on the ChatGPT subscription, over a pool of warm Responses WebSockets.
// A running response can't be cancelled on its socket, so one that's no longer wanted is left to finish there, unheard.
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";

export const MODEL = "gpt-6.3-astra";
/** What works from his words rather than their sound. About a second on ultrafast, which only one plan has and which counts three times. */
export const FAST = { model: process.env.RIFF_FAST?.split(":")[0] ?? "gpt-6.2-sol", effort: process.env.RIFF_FAST?.split(":")[1] ?? "low" };
/** Without ultrafast this is quicker, but loses the thread of anything long. */
const SHORT = { model: "gpt-6.1-terra", effort: "low" };
let plan = "", throttled = 0;
const ultrafast = (p = plan) => p === "promax" && Date.now() > throttled;
export const fastest = (round = 0) => ultrafast() || round > 2 || process.env.RIFF_FAST ? FAST : SHORT;
/** No acknowledgement, then additional time to first output. Sol routinely needs >1.2 s to create
 *  a response with two displays, even when it's already acknowledged the request. */
export const SLOW: Record<string, [number, number]> = { [SHORT.model]: [800, 500], [FAST.model]: [1800, 1700], [MODEL]: [2000, 1500] };
/** A test can put a stand-in here, which never sees the login. */
const STANDIN = process.env.RIFF_ASTRA_URL, URL = STANDIN ?? "wss://chatgpt.com/backend-api/codex/responses";
const SPARE = 4, MAX_AGE = 50 * 60_000;
const cacheKey = randomUUID();

export type Part = { type: "input_text"; text: string } | { type: "input_image"; image_url: string; detail?: string } | { type: "input_audio"; audio_url: string; format: object };
export type Result = { text: string; first: number; total: number; tier: string; usage: any; stats?: { plan?: string; requested: string; continued: boolean; pictures: number; server?: number; engine?: number }; /** Characters sent. */ size?: number; /** To go on from here without sending it all again. */ ready?: Ready };
/** One tool call as it's being written. */
export type Calling = { id: string; name: string; args: string; whole: boolean };
export const text = (text: string): Part => ({ type: "input_text", text });
export const audio = (pcm: Int16Array): Part => ({ type: "input_audio",
	audio_url: `data:audio/pcm;base64,${Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64")}`, format: { type: "audio/pcm", sample_rate: 16000 } });

type Socket = { ws: WebSocket; ready: Promise<void>; born: number; busy: boolean; account?: string; plan?: string; /** No longer wanted, even if it's still connecting. */ gone?: boolean; /** The newest answer on it, which is all it remembers. */ last?: string };
/** A socket that already has these items, so only what follows them has to go. */
export type Ready = { s: Socket; id: string; sent: object[] };
const pool = new Set<Socket>();
export const limits: { used?: number; resets?: number } = {};

/** When each account that ran out can be used again. */
const spent = new Map<string, number>(), used = (id: string) => (spent.get(id) ?? 0) > Date.now();
const clock = (at: number) => new Date(at).toLocaleString("en-US", { hour: "numeric", minute: "2-digit", ...at - Date.now() > 12 * 3_600_000 && { weekday: "long" } });
/** Said to him as it is, and trying again at once won't help. */
export class Told extends Error {}
export const away = () => new Told("I can’t reach ChatGPT, so I couldn’t finish that. Try again in a minute.");
export class LimitError extends Told {
	constructor(readonly until: number) { super(`ChatGPT’s usage limit has run out, so I can’t work until ${clock(until)}.`); this.name = "LimitError"; }
}
const claims = (auth: any) => { try { return JSON.parse(Buffer.from(auth.access.split(".")[1], "base64url").toString()); } catch { return {}; } };
/** The person, not the workspace: people in one ChatGPT workspace share its account ID but not their limits. */
const person = (auth: any): string => claims(auth).sub ?? auth.accountId;
/** A second ChatGPT login for Riff alone, kept by openai-account, for when Pi's has run out. Only ever read: its refresh token
 *  works once, and belongs to openai-account. */
async function spare() {
	const who = process.env.RIFF_SPARE_LOGIN; if (!who) return;
	const file = await Bun.file(`${homedir()}/.local/state/openai-account/${who}/pi.json`).json().catch(() => {}), a = file?.["openai-codex"] ?? file;
	return a?.access && a.expires > Date.now() + 60_000 && !used(person(a)) ? a : undefined;
}

async function credentials() {
	// Pi owns this login and refreshes it. Read it fresh each time so an account switch takes effect.
	if (STANDIN) return { access: "", accountId: "stand-in" };
	const auth = (await Bun.file(homedir() + "/.pi/agent/auth.json").json())["openai-codex"];
	if (!auth) throw new Told("Pi isn’t signed in to ChatGPT on the server, so I can’t work. Sign in there and try again.");
	if (auth.expires < Date.now() + 60_000) throw new Told("The ChatGPT login has expired, so I can’t work. Send Pi any message on the server to renew it, then try again.");
	return used(person(auth)) && await spare() || auth;
}

/** Set while whoever is signed in now has run out and nobody can stand in. */
export async function full() { const id = person(await credentials()); return used(id) ? new LimitError(spent.get(id)!) : undefined; }

// ChatGPT sometimes refuses connections or leaves them hanging for ten seconds. After a failure everything waits together,
// longer each time, until one connects again.
let keep = false, refill: Timer | undefined, pause = 0, resume = 0;
function open(): Socket {
	const s = { born: Date.now(), busy: false } as Socket;
	s.ready = credentials().then(auth => new Promise<void>((ok, no) => {
		if (s.gone) return no(new Error("No longer needed"));
		s.account = person(auth); plan = s.plan = claims(auth)["https://api.openai.com/auth"]?.chatgpt_plan_type ?? "";
		const id = randomUUID(), late = setTimeout(() => { no(new Error("ChatGPT took too long to connect")); s.ws.close(); }, 12_000);
		s.ws = new WebSocket(URL, { headers: { Authorization: `Bearer ${auth.access}`, "chatgpt-account-id": auth.accountId, originator: "pi", "User-Agent": "pi",
			"OpenAI-Beta": "responses_websockets=2026-02-06", "x-responsesapi-include-timing-metrics": "true", "x-client-request-id": id, "session-id": cacheKey } } as any);
		s.ws.onopen = () => { clearTimeout(late); pause = resume = 0; ok(); };
		s.ws.onerror = () => { clearTimeout(late); no(new Error("Couldn't connect to ChatGPT")); };
		s.ws.onclose = e => { clearTimeout(late); pool.delete(s); no(new Error(`ChatGPT closed the connection (${e.code})`)); };
	}));
	s.ready.catch(() => {
		pool.delete(s);
		if (s.gone) return;
		if (Date.now() >= resume) resume = Date.now() + (pause = Math.min(30_000, pause * 2 || 300)); // sockets that fail together count once
		refill ??= setTimeout(() => { refill = undefined; if (keep) fill(); }, resume - Date.now());
	});
	pool.add(s);
	return s;
}
function drop(s: Socket) { s.gone = true; pool.delete(s); s.ws?.close(); }
function fill() {
	if (Date.now() < resume) return;
	let idle = [...pool].filter(s => !s.busy).length;
	while (idle++ < SPARE) open();
}

/** Keep spare connections ready. Connecting takes about a second, which would otherwise land on the user. */
export function warm() {
	keep = true;
	for (const s of pool) if (!s.busy && Date.now() - s.born > MAX_AGE) drop(s);
	void credentials().then(auth => { for (const s of pool) if (!s.busy && s.account && s.account !== person(auth)) drop(s); }).catch(() => {}).then(() => { if (keep) fill(); }); // he may have switched accounts
}
export function cool() { keep = false; clearTimeout(refill); refill = undefined; for (const s of pool) if (!s.busy) drop(s); }

export const reachable = () => [...pool].some(s => s.ws?.readyState === 1);
/** Take a connected socket. While none is ready this takes whichever connects first, and opens more if they hang. */
async function claim(signal?: AbortSignal): Promise<Socket> {
	const until = Date.now() + 15_000, who = await credentials().then(person, () => undefined);
	let why: unknown;
	for (;;) {
		if (signal?.aborted) throw new DOMException("Superseded", "AbortError");
		for (const s of pool) if (!s.busy && s.account && who && s.account !== who && used(s.account)) drop(s); // if nobody has room, it says so itself
		const s = [...pool].find(s => !s.busy && s.ws?.readyState === 1);
		// Use sockets in turn so a second listen doesn't immediately evict the most recent tool call.
		if (s) { pool.delete(s); pool.add(s); s.busy = true; s.last = undefined; queueMicrotask(() => { if (keep) fill(); }); return s; }
		if (why instanceof Told) throw why;
		if (Date.now() > until) throw away();
		if (pause > 2000) { pause = 2000; resume = Math.min(resume, Date.now() + pause); } // someone is waiting now
		fill();
		const idle = [...pool].filter(s => !s.busy);
		if (idle.length && idle.length < 8 && Date.now() >= resume && idle.every(s => Date.now() - s.born > 1200)) idle.push(open());
		await Promise.race([...(idle.length ? [Promise.any(idle.map(s => s.ready)).catch(e => { why = e.errors[0]; return Bun.sleep(100); })] : []), Bun.sleep(400)]);
	}
}

export type Asking = { model?: string; effort?: string; signal?: AbortSignal; onText?: (all: string) => void; /** Each time more of a call is there. */ onCall?: (c: Calling, index: number) => void; timing?: (phase: string) => void; ready?: Ready };
export function ask({ system, parts, ...input }: Asking & { system: string; parts: Part[] }): Promise<Result> {
	return respond({ ...input, items: [{ type: "message", role: "developer", content: [text(system)] }, { type: "message", role: "user", content: parts }] });
}
/** One round of a conversation, which may call tools. What it made comes back in `items`, to put in the next round. */
export async function respond(input: Parameters<typeof once>[0]) {
	// Once a streamed step could have run, only the caller knows whether a retry is safe.
	let called = false;
	const { onCall } = input;
	try { return await once(onCall ? { ...input, onCall: (c, n) => { called = true; onCall(c, n); } } : input); }
	catch (e) {
		if (called || input.signal?.aborted) throw e;
		if (/request rate increased too quickly/i.test((e as Error).message) && ultrafast()) { throttled = Date.now() + 5 * 60_000; return once(input); }
		if ((e as Error).message === "ChatGPT went quiet") return once(input);
		if (e instanceof LimitError && !used(person(await credentials()))) return once(input);
		throw e;
	}
}
/** Upload while he's still talking. This saves a transfer, not inference: generate:false doesn't prime
 *  the model's prompt cache. One use each: `free` it if it isn't used. */
export async function preload(input: Asking & { items: object[]; tools?: object[] }): Promise<Ready | undefined> {
	try { return (await once({ ...input, generate: false })).ready; } catch { return; }
}
export function free(r: Ready) { if (r.s.last === r.id) r.s.busy = false; }
async function once(input: Asking & { items: object[]; tools?: object[]; generate?: false }): Promise<Result & { items: any[] }> {
	const t0 = performance.now(), { ready } = input;
	input.timing?.("ask");
	const going = ready && ready.s.last === ready.id && ready.s.ws.readyState === 1 && pool.has(ready.s) && ready.sent.every((x, i) => x === input.items[i]);
	if (ready && !going) free(ready);
	const s = going ? ready.s : await claim(input.signal);
	s.busy = true; s.last = undefined;
	input.timing?.("connected");
	const sent = going ? input.items.slice(ready.sent.length) : input.items;
	const stats: NonNullable<Result["stats"]> = { plan: s.plan, requested: input.model === FAST.model && ultrafast(s.plan) ? "ultrafast" : "priority", continued: !!going,
		pictures: sent.reduce((n, x: any) => n + (Array.isArray(x.content) ? x.content.filter((p: Part) => p.type === "input_image").length : 0), 0) };
	let out = "", first = 0, body = "", ack = false;
	const items: any[] = [], calls = new Map<number, Calling>();
	return await new Promise<Result & { items: any[] }>((ok, no) => {
		// Closing it would throw away a warm connection, and the next request would wait a second for another.
		let heard = true;
		const abort = () => { heard = false; input.signal?.removeEventListener("abort", abort); no(new DOMException("Superseded", "AbortError")); };
		const timer = setTimeout(() => { drop(s); finish(() => no(new Error("ChatGPT didn't answer in time"))); }, 180_000);
		const quiet = () => { drop(s); finish(() => no(new Error(input.onCall ? "ChatGPT stream stalled" : "ChatGPT went quiet"))); };
		const unanswered = setTimeout(quiet, 12_000);
		let stalled: Timer | undefined;
		const finish = (f: () => void) => { clearTimeout(timer); clearTimeout(unanswered); clearTimeout(stalled); s.busy = false; input.signal?.removeEventListener("abort", abort); f(); };
		if (input.signal?.aborted) { finish(() => {}); return abort(); }
		input.signal?.addEventListener("abort", abort, { once: true });
		s.ws.onclose = e => { pool.delete(s); finish(() => no(new Error(`ChatGPT closed the connection (${e.code} ${e.reason})`))); };
		s.ws.onmessage = ({ data }) => {
			if (s.gone) return;
			const e = JSON.parse(String(data));
			clearTimeout(unanswered);
			// Reasoning can be silent. Watch for stalls only once words or a tool call start coming through.
			if (input.onCall && s.busy && (
				(e.type === "response.output_text.delta" || e.type === "response.function_call_arguments.delta") && e.delta ||
				e.type === "response.output_item.added" && e.item?.type === "function_call" ||
				stalled && e.type === "response.output_item.done"
			)) {
				if (stalled) stalled.refresh(); else stalled = setTimeout(quiet, 12_000);
			}
			if (e.type === "codex.rate_limits") {
				if (heard && !ack) { ack = true; input.timing?.("ack"); }
				limits.used = e.rate_limits?.primary?.used_percent; limits.resets = e.rate_limits?.primary?.reset_at;
			} else if (e.type === "responsesapi.websocket_timing") {
				// Only durations. The provider packet also contains identifiers, which we don't log.
				const m = e.timing_metrics;
				if (Number.isFinite(m?.server_timing_total_ms)) stats.server = Math.round(m.server_timing_total_ms);
				if (Number.isFinite(m?.critical_path?.engine_wall_ms)) stats.engine = Math.round(m.critical_path.engine_wall_ms);
			}
			else if (e.type === "error" || e.type === "response.failed" || e.type === "response.incomplete") {
				drop(s);
				if (e.error?.type === "usage_limit_reached") {
					const until = e.error.resets_at * 1000 || Date.now() + 5 * 60_000, rest = () => { for (const x of pool) if (!x.busy) drop(x); };
					if (s.account) spent.set(s.account, until);
					rest(); setTimeout(rest, Math.min(until - Date.now(), 2 ** 31 - 1)).unref(); // connect again as whoever has room, now and then
					return finish(() => no(new LimitError(until)));
				}
				finish(() => no(new Error((e.error ?? e.response?.error ?? e.response?.incomplete_details)?.message ?? e.type)));
			} else if (e.type === "response.completed" || e.type === "response.done") {
				if (!heard && input.onCall && input.generate !== false) {
					const u = e.response.usage;
					console.info(`mac discarded ${input.model ?? MODEL} in=${u?.input_tokens} cached=${u?.input_tokens_details?.cached_tokens} out=${u?.output_tokens} requested=${stats.requested} pics=${stats.pictures} totalMs=${Math.round(performance.now() - t0)}`);
				}
				s.last = e.response.id;
				finish(() => { s.busy = input.generate === false && heard; ok({ items, text: out, first, total: performance.now() - t0, tier: e.response.service_tier ?? "unknown", usage: e.response.usage, stats, size: body.length, ...(s.last && { ready: { s, id: s.last, sent: [...input.items, ...items] } }) }); });
			}
			else if (!heard) return;
			else if (e.type === "response.created") input.timing?.("created");
			else if (e.type === "response.output_text.delta") {
				if (!first) { first = performance.now() - t0; input.timing?.("token"); }
				out += e.delta; input.onText?.(out);
			}
			else if (e.type === "response.output_item.added" && e.item?.type === "function_call") calls.set(e.output_index, { id: e.item.call_id, name: e.item.name, args: "", whole: false });
			else if (e.type === "response.function_call_arguments.delta") {
				const c = calls.get(e.output_index);
				if (c) { if (!c.args) input.timing?.("token"); c.args += e.delta; input.onCall?.(c, [...calls.values()].indexOf(c)); }
			}
			else if (e.type === "response.output_item.done") {
				const { id, status, ...item } = e.item; items.push(item);
				const c = calls.get(e.output_index);
				if (c) { c.args = e.item.arguments; c.whole = true; input.onCall?.(c, [...calls.values()].indexOf(c)); }
			}
		};
		s.ws.send(body = JSON.stringify({ type: "response.create", model: input.model ?? MODEL, store: false, stream: true, prompt_cache_key: cacheKey,
			text: { verbosity: "low" }, reasoning: { effort: input.effort ?? "low" }, service_tier: stats.requested,
			...(input.tools && { tools: input.tools, tool_choice: "auto", parallel_tool_calls: true, include: ["reasoning.encrypted_content"] }),
			...(input.generate === false && { generate: false }), ...(going && { previous_response_id: ready.id }),
			input: sent }));
		input.timing?.("queued");
	});
}

/** The model catalog says audio works even on accounts where it doesn't, so play Astra a known clip and check what it heard. */
export async function hears(): Promise<{ ok: boolean; detail: string; /** Never got an answer, which says nothing about its hearing. */ unsure?: boolean }> {
	try {
		const clip = new Int16Array(await Bun.file(import.meta.dir + "/../test/a.pcm").arrayBuffer());
		const r = await ask({ system: "Write down exactly what the recording says. If there is no audio, write NO AUDIO.", parts: [audio(clip)] });
		return { ok: /headline/i.test(r.text) && /green/i.test(r.text), detail: r.text };
	} catch (e) { return { ok: false, unsure: true, detail: (e as Error).message }; }
}
