// Riff Live's page edits are text, so Azure's Astra can write them while ChatGPT's limit has run out. It can't take sound, so
// Riff's own voice never comes here. The Pi provider named in RIFF_AZURE says where it is and how to get the key; nothing is kept here.
import { homedir } from "node:os";
import { ask, full, LimitError, MODEL, type Asking, type Part, type Result } from "./astra.ts";

/** Everything Riff sends Azure, whoever asked, stays under these. */
export const CAP = { hourly: 60, output: 16_000 };
const sent: number[] = [];
let tried = 0, key: { at: number; value: string } | undefined;

/** For words and pictures only. Always ChatGPT first: Azure costs money, so it is only for when no login has room left. */
export async function askText(input: Asking & { system: string; parts: Part[] }): Promise<Result> {
	// Whoever is signed in now, so a switch to a login with room left ends this at once. A limit can be lifted early too.
	let limit = await full().catch(() => undefined); // a login that has just expired still works on a connection that is open
	if (!limit || Date.now() - tried > 5 * 60_000) try { return await ask(input); } catch (e) { if (!(e instanceof LimitError)) throw e; limit = e; tried = Date.now(); }
	try { return await azure(input); } catch (e) {
		if ((e as Error).name === "AbortError") throw e;
		throw new Error(`${limit.message} ${(e as Error).message}`);
	}
}

/** Runs only as long as it's wanted, and takes whatever it started with it. */
export async function credential(command: string, signal: AbortSignal, ms = 10_000): Promise<string> {
	signal.throwIfAborted();
	const p = Bun.spawn(["/bin/sh", "-c", command], { stdout: "pipe", stderr: "ignore", stdin: "ignore", detached: true });
	const kill = () => { try { process.kill(-p.pid, "SIGKILL"); } catch { p.kill("SIGKILL"); } }, late = setTimeout(kill, ms);
	signal.addEventListener("abort", kill, { once: true });
	try {
		const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
		signal.throwIfAborted();
		if (code || !out.trim()) throw new Error("There’s no key for Azure.");
		return out.trim();
	} finally { clearTimeout(late); signal.removeEventListener("abort", kill); }
}

async function azure({ system, parts, effort = "low", signal, onText }: Parameters<typeof askText>[0]): Promise<Result> {
	if (!signal) throw new Error("Azure is only for something he asked for."); // so Stop always reaches it
	signal.throwIfAborted();
	const t0 = performance.now(), p = (await Bun.file((process.env.HOME || homedir()) + "/.pi/agent/models.json").json()).providers?.[process.env.RIFF_AZURE ?? ""];
	if (!p?.apiKey?.startsWith("!") || !/^https:\/\/[\w-]+\.cognitiveservices\.azure\.com\//.test(p.baseUrl)) throw new Error("Azure isn’t set up on this machine.");
	if (!key || Date.now() - key.at > 5 * 60_000) key = { at: Date.now(), value: await credential(p.apiKey.slice(1), signal) };
	signal.throwIfAborted();
	while (sent[0] < Date.now() - 3_600_000) sent.shift();
	if (sent.length >= CAP.hourly) throw new Error(`Azure’s hourly limit for Riff is reached too, so I can’t change pages until ${new Date(sent[0] + 3_600_000).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}.`);
	sent.push(Date.now());
	const r = await fetch(p.baseUrl + "/responses", { method: "POST", signal: AbortSignal.any([AbortSignal.timeout(90_000), signal]), headers: { "api-key": key.value, "content-type": "application/json" },
		body: JSON.stringify({ model: MODEL, store: false, stream: true, max_output_tokens: CAP.output, prompt_cache_key: "riff-live", text: { verbosity: "low" }, reasoning: { effort },
			input: [{ role: "developer", content: [{ type: "input_text", text: system }] }, { role: "user", content: parts }] }) });
	if (!r.ok || !r.body) { if (r.status === 401) key = undefined; throw new Error(`Azure answered ${r.status}.`); }
	let text = "", first = 0, rest = "";
	const decoder = new TextDecoder();
	for await (const chunk of r.body) {
		const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n"); rest = lines.pop()!;
		for (const line of lines) {
			if (!line.startsWith("data: {")) continue;
			const e = JSON.parse(line.slice(6));
			if (e.type === "response.output_text.delta") { first ||= performance.now() - t0; text += e.delta; onText?.(text); }
			else if (e.type === "response.completed") return { text, first, total: performance.now() - t0, tier: "azure", usage: e.response.usage };
			else if (e.type === "response.incomplete") throw new Error("That was too long for one Azure request.");
			else if (/^(error|response\.failed)$/.test(e.type)) throw new Error((e.error ?? e.response?.error ?? e)?.message ?? e.type);
		}
	}
	throw new Error("Azure stopped halfway.");
}
