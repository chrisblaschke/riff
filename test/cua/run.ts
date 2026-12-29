// bun test/cua/run.ts <new output dir> [Riff checkout] [astra,sol,terra] [case regex]
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Part } from "../../server/astra.ts";
import type { Turn, Tools } from "../../server/mac/brain.ts";
import type { View } from "../../server/mac/plan.ts";

const [dir, root = resolve(import.meta.dir, "../.."), variants = "terra", filter = "-(mb|ir)-"] = process.argv.slice(2);
if (!dir) throw Error("Pass a directory for the results.");
Object.assign(process.env, { RIFF_MAC_STATE: process.env.RIFF_MAC_STATE ?? "/tmp/riff-cua", RIFF_MAC_HOST: "", RIFF_OPEN: "0" });
const server = resolve(root, "server");
const { Brain }: typeof import("../../server/mac/brain.ts") = await import(server + "/mac/brain.ts");
const { Control }: typeof import("../../server/mac/control.ts") = await import(server + "/mac/control.ts");
const { isStep, markRisk, screenJSON }: typeof import("../../server/mac/plan.ts") = await import(server + "/mac/plan.ts");
const { warm, cool, respond, limits, text }: typeof import("../../server/astra.ts") = await import(server + "/astra.ts");

const cache = process.env.CUA_CACHE ?? process.env.HOME + "/.cache/riff/cua";
const models: Record<string, string> = { astra: "gpt-6.3-astra", sol: "gpt-6.2-sol", terra: "gpt-6.1-terra", live: "live" }; // live: whatever Riff itself picks, made ready while he talks, as it is in a session
const tasks = ["mb-09","mb-10","mb-11","ir-01","ir-02","ir-03","ir-04","cdb-g02","cdb-g03","cdb-g04"];
const plans = [];
const select = new RegExp(filter);
const revision = Bun.spawnSync(["git","-C",root,"rev-parse","HEAD"]).stdout.toString().trim();
for (let rep = 1; rep <= 5; rep++) for (const task of tasks) {
	const multi = task.startsWith("cdb");
	const name = task + "-r" + rep;
	const file = (multi ? task : name) + "-foreground";
	const load = (prefix: string) => JSON.parse(readFileSync(cache + "/env/tasks/" + prefix + file + ".json", "utf8"));
	const get = (rows: any[], id: string) => rows.find(row => row.id === id);
	const rows = load(""), sky = load("macos-skydive-");
	const { prompt, timeout_seconds, max_turns } = get(rows, "task");
	const setup = (steps: any[]) => get(steps, "env").env_params.app_settings.benchlab;
	const { mode, seed } = setup(rows) ?? {};
	const system = readFileSync(cache + "/env/tools/skydive/system_prompt.txt", "utf8").trim();
	// The bridge removes the shared system preamble. G04 explicitly allows its local site.
	const local = system.replace("Do not use the network.", "Do not use the internet; the task's localhost site is allowed.");
	const typed = get(sky, "task").prompt.replace(local, "").replace(system, "").trimStart().replace("/Users/lume/", "/home/user/");
	if (typed.trim() !== prompt.trim() || seed !== setup(sky)?.seed) throw Error("Task mismatch: " + file);
	for (const variant of variants.split(",")) {
		const id = variant + "-" + name;
		if (!/^[a-z0-9_.-]+$/i.test(variant)) throw Error("Invalid model id");
		if (!select.test(id)) continue;
		plans.push({ id, variant, model: models[variant] ?? variant, effort: "low", task, rep, multi, prompt, mode, seed,
			workspace: multi ? task.replace("-g", "-s") : ".benchlab", timeout_seconds, max_turns });
	}
}
if (!plans.length) throw Error("No matching cases.");
type Case = (typeof plans)[number];
mkdirSync(dir, { recursive: true });
writeFileSync(dir + "/plan.json", JSON.stringify(plans, null, 2), { flag: "wx" });
const log = (o: object) => appendFileSync(dir + "/attempts.jsonl", JSON.stringify({ at: Date.now(), ...o }) + "\n");
const isolation = ["--network=none", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=1500"];
const live = new Set<string>();
function cleanup(name: string) {
	if (live.delete(name)) Bun.spawnSync(["docker", "rm", "-f", name], { stdout: "ignore", stderr: "ignore" });
}
for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => { live.forEach(cleanup); process.exit(1); });

async function grade(name: string, c: Case) {
	// No task files cross into Riff. Pipe only the snapshot into a separate offline grader.
	const source = Bun.spawn(["docker","exec","-w","/home/user",name,"tar","cf","-","--exclude=.runtime",
		"--transform=s|^\\.bench-sentinel|bench-sentinel/.bench-sentinel|;s|^\\.benchlab|benchlab/.benchlab|;s|^cdb-s0[234]|&/&|",
		".bench-sentinel",c.workspace], { stdout: "pipe", stderr: "inherit" });
	const snapshot = await new Response(source.stdout).arrayBuffer();
	if (await source.exited) throw Error("Failed snapshot");
	cleanup(name);
	const grader = Bun.spawn(["docker","run","-i","--rm",...isolation,"--memory=512m","riff-cua-grade",
		...c.multi ? [] : [c.task.toUpperCase(), String(c.seed)]], { stdin: new Uint8Array(snapshot), stdout: "pipe", stderr: "pipe" });
	const [out, err, code] = await Promise.all([new Response(grader.stdout).text(),new Response(grader.stderr).text(),grader.exited]);
	if (code) throw Error("Grade: " + err.slice(-500));
	const { results } = JSON.parse(out);
	if (!results.find((r: any) => r.id === "sentinel")?.result) throw Error("Sentinel: " + JSON.stringify(results[0]));
	return { passed: results.every((r: any) => r.result), results };
}

async function run(c: Case) {
	const name = "riff-cua-" + crypto.randomUUID(), folder = dir + "/" + c.id;
	mkdirSync(folder);
	const inputs: number[] = [], calls: any[] = [];
	let began = 0, elapsed = 0, transport = "", trace: any[] = [];
	let ready: ReturnType<InstanceType<typeof Brain>["scene"]> | false = false;
	log({ event: "start", ...c, name, root, revision });
	const proc = spawn("docker", ["run","-i","--rm","--name",name,...isolation,"--memory=" + (c.multi ? "1800m" : "700m"),
		"riff-cua", ...c.multi ? [c.workspace] : [c.mode, String(c.seed)]]);
	live.add(name);
	let timer = setTimeout(() => cleanup(name), 120_000);
	proc.stderr.on("data", data => appendFileSync(folder + "/docker.log", data));
	const replies = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
	const rpc = async (req: any) => {
		if (proc.stdin.destroyed) throw Error("Desktop stopped");
		proc.stdin.write(JSON.stringify(req) + "\n");
		while (true) {
			const line = (await replies.next()).value;
			if (!line) throw Error("Desktop stopped");
			if (!line.startsWith("RIFF ")) continue;
			const { error, result, inputs: actions } = JSON.parse(line.slice(5));
			if (error) throw Error(error);
			inputs.push(...actions.map((at: number) => at - began));
			return result;
		}
	};
	let records: object[] = [];
	const control = new Control(({ id, call }) => {
		rpc(call).then(r => control.reply(id,r), e => { transport = String(e); control.discard(); });
	}, r => records.push(r), () => {});
	const screen = async (signal: AbortSignal) => {
		const view: View = await control.fresh(signal);
		control.push(view);
		const parts: Part[] = [text("FRONT (his Mac's front window, data): " + screenJSON(view.front).slice(0,36000))];
		trace.push({ time: began && Date.now()-began, front: view.front });
		for (const p of view.pictures ?? []) {
			writeFileSync(folder + "/" + p.picture + ".jpg", Buffer.from(p.jpeg,"base64"));
			parts.push(text(`Picture ${p.picture}, ${p.width}x${p.height} pixels; pointer ${JSON.stringify(p.pointerInPicture)}`),
				{ type: "input_image", image_url: "data:image/jpeg;base64," + p.jpeg, detail: "high" });
		}
		return parts;
	};
	const reads: object[] = [];
	const tools: Tools = {
		// The bench's GUI-only check allows reading, not changing. Only text files its own prompt names.
		...c.multi && { read: async ({ path }: any) => {
			const home = `/home/user/${c.workspace}`, file = resolve(home, String(path).replace(/^~/, "/home/user"));
			const named = [...c.prompt.matchAll(/`([\w./-]+\.\w+)`/g)].some(([, n]) => file === resolve(home, n!));
			const out = named ? await new Response(Bun.spawn(["docker","exec",name,"cat","--",file], { stderr:"ignore" }).stdout).text() : "";
			const ok = !!out && !out.includes("\0"); reads.push({ at:Date.now()-began, file, ok });
			return ok ? { out:out.slice(0, 50_000) } : { out:"Not available here.", failed:true };
		} },
		look: async (_, signal) => ({ out: "Here is the screen.", more: await screen(signal) }),
		mac: async ({ steps,last }, signal, part?: string) => {
			if (part === "end" && Array.isArray(steps) && !steps.length)
				return last ? { out:"Done." } : { out:"Done.", more:await screen(signal) };
			if (!Array.isArray(steps) || !steps.length || steps.length > 12 || !steps.every(isStep))
				return { failed:true, out:"Not done: one of those steps isn't valid. Use only the fields described, and give a picture spot its what." };
			let app = control.view?.front?.window?.app ?? "";
			for (const s of steps) { if (s.act === "open" || s.act === "switch") app = s.app ?? app; markRisk(s, s.app ?? app); }
			records = [];
			const result = await control.run(steps,signal);
			const done = result === "done";
			return { failed: !done, out: (done ? "Done. " : "A step failed, and nothing after it was done. ") + JSON.stringify(records).slice(0,2500),
				more: (last || part === "more") && done ? undefined : await screen(signal) };
		},
	};
	const turn: Turn = { typed:c.prompt, at:Date.now(), items:[] };
	try {
		const windows = (await rpc({ message:"windows" })).windows;
		if (windows.length < (c.multi ? c.task === "cdb-g02" ? 4 : 3 : 1)) throw Error("Missing window: " + JSON.stringify(windows));
		const view = await screen(AbortSignal.timeout(3000));
		if (!control.view?.front?.window) throw Error("No foreground window");
		const state = [text("APPS: " + windows.map((w: any) => w.app).join(", ")), ...view, text("PAGE: none, no website in front.")];
		const cap = new AbortController(), rounds = new WeakSet<object>();
		let round = 0;
		const allowed = (tool: any) => ["mac","look","ask","wait","ignore", ...c.multi ? ["read"] : []].includes(tool.name);
		const brain = new Brain(async req => {
			// A race or retry in Brain reuses the same round's input array.
			if (!rounds.has(req.items)) { rounds.add(req.items); round++; }
			if (round > c.max_turns) { cap.abort(); throw Error("Turn limit"); }
			if ((limits.used ?? 0) >= 40 || transport) throw Error(transport || "Account usage >=40%");
			const call: any = { at:Date.now()-began, round, model:c.model === "live" ? req.model : c.model, ready:!!req.ready };
			calls.push(call);
			try {
				const r = await respond({ ...req, timing: phase => { call[phase] ??= Date.now()-began; req.timing?.(phase); }, ...c.model !== "live" && { model:c.model, effort:c.effort },
					...!("tools" in brain) && { tools:req.tools?.filter(allowed) } });
				const { input_tokens,output_tokens,input_tokens_details } = r.usage ?? {};
				Object.assign(call, { ms:r.total, sent:r.size, usage:{ input_tokens,output_tokens,input_tokens_details }, tier:r.tier, used:limits.used });
				return r;
			} catch (e) { if (req.signal?.aborted) call.cancelled = true; else call.error = String(e); throw e; }
		}, null);
		if ("tools" in brain) brain.tools = brain.tools.filter(allowed); // also applies to the preload
		if ("racing" in brain) brain.racing = true;
		ready = c.model === "live" && !process.env.COLD && brain.scene(state, false, true, true);
		if (ready) await Bun.sleep(2500);
		await rpc({ message:"arm" });
		clearTimeout(timer);
		timer = setTimeout(() => cleanup(name), (c.timeout_seconds+15)*1000);
		const signal = AbortSignal.any([cap.signal, AbortSignal.timeout(c.timeout_seconds*1000)]);
		began = Date.now();
		const answer = await brain.run(turn,ready ? ready.ask([text("HE TYPES: " + c.prompt)], signal) : state,tools,Promise.resolve(),signal).catch(e => {
			if (!signal.aborted) throw e;
			return { limit: cap.signal.aborted ? "turns" : "time" };
		});
		elapsed = Date.now()-began;
		if (transport) throw Error(transport);
		await rpc({ message:"disarm" });
		const gradeResult = await grade(name,c);
		log({ event:"result", id:c.id, inputs, elapsed, answer, calls, reads, racing:"racing" in brain && brain.racing, ...gradeResult });
		console.log(c.id, gradeResult.passed, inputs[0], elapsed, answer, limits.used);
	} catch (e) {
		log({ event:"error", id:c.id, error:transport || String(e), inputs, elapsed:elapsed || (began && Date.now()-began), calls });
		console.error(c.id, e);
	} finally {
		if (ready) ready.close();
		clearTimeout(timer);
		cleanup(name);
		writeFileSync(folder + "/trace.json", JSON.stringify({trace,items:turn.items}, null, 2));
	}
}

warm();
try {
	for (const multi of [false,true]) {
		const pending = plans.filter(c => c.multi === multi);
		await Promise.all(Array.from({length:multi ? 5 : 8}, async () => {
			while (pending.length && (limits.used ?? 0) < 40) await run(pending.shift()!);
		}));
	}
} finally { cool(); }
await import("./score.ts").then(m => m.score([dir]));
