// Pair exact public repetitions. Additional directories replace whole attempts (including errors), never best-of.
import { readFileSync, writeFileSync } from "node:fs";
if (import.meta.main) score(process.argv.slice(2));

function sorted(a: number[]) { return a.toSorted((x, y) => x-y); }
function med(values: number[]) {
	const a = sorted(values), n = a.length;
	return n ? (a[Math.floor(n/2)] + a[Math.floor((n-1)/2)])/2 : undefined;
}
function stats(values: number[]) {
	const a = sorted(values);
	return a.length ? [med(a)!,a[Math.ceil(.9*a.length)-1]].map(v => (v/1000).toFixed(2)).join("/") : "—";
}
function measure(inputs: number[]) {
	const raw = sorted(inputs), actions = raw.filter((t,i) => i === 0 || t - raw[i-1] >= 250);
	return { first: actions[0], gaps: actions.slice(1).map((t,i) => t - actions[i]) };
}

// trycua scans tool inputs only for mcp__ tools. Present each native GUI
// call as one such block. No shell, file or other built-ins were offered.
function scan(calls: Record<string, any[]>) {
	const py = `import sys,json
sys.path.insert(0, "/grade/trycua/scoring")
import bench_v2
def check(items):
    blocks = []
    for item in items:
        try: args=json.loads(item["arguments"])
        except ValueError: args=item["arguments"]
        blocks.append(dict(type="tool_use",name="mcp__riff__"+item["name"],input=args))
    return bench_v2.scan_events([dict(type="assistant",message=dict(content=blocks))])[0]
print(json.dumps({k:check(v) for k,v in json.load(sys.stdin).items()}))`;
	const p = Bun.spawnSync(["docker","run","--rm","-i","--network=none","--memory=512m","--cap-drop=ALL",
		"--entrypoint=python3","riff-cua-grade","-c",py], { stdin:Buffer.from(JSON.stringify(calls)) });
	if (p.exitCode) throw Error(p.stderr.toString());
	return JSON.parse(p.stdout.toString());
}

export function score(dirs: string[]) {
	const read = (path: string) => readFileSync(path, "utf8").trim();
	const plans = new Map<string, any>(), outcomes = new Map<string, any>();
	for (const dir of dirs) {
		const rows = read(dir + "/attempts.jsonl").split("\n").map(l => JSON.parse(l));
		const planned = JSON.parse(read(dir + "/plan.json"));
		const starts = rows.filter(r => r.event === "start"), ends = rows.filter(r => r.event !== "start");
		console.log(dir, { planned: planned.length, started: starts.length, finished: ends.length,
			errors: ends.filter(r => r.event === "error").length, missing: starts.length - ends.length });
		for (const c of planned) {
			plans.set(c.id, c);
			outcomes.delete(c.id);
		}
		for (const r of ends) outcomes.set(r.id, { ...r,dir });
	}
	const sky = JSON.parse(read(process.env.SKY_INPUTS ?? process.env.HOME + "/.cache/riff/sky_inputs.json"));
	const inputs = Object.fromEntries([...outcomes.values()].map(r => [r.id,
		JSON.parse(read(r.dir + "/" + r.id + "/trace.json")).items.filter((x: any) => x.type === "function_call")]));
	const violations = scan(inputs);
	writeFileSync(dirs[0] + "/scan.json", JSON.stringify(violations,null,2));
	const rows = [], compared = new Set();
	for (const c of plans.values()) {
		const key = c.task + "-r" + c.rep;
		const { task, rep, seed, multi } = c;
		const r = outcomes.get(c.id);
		if (!r || r.event !== "result") { console.error("Not scored:", c.id, r?.error); process.exitCode = 1; continue; }
		if (!compared.has(key)) {
			const s = sky.find((x: any) => x.id === key + "-foreground");
			rows.push({ task, rep, seed, multi, model:"skydive", pass:s.passed, total:Math.round(s.dur*1000), errors:undefined,
				...measure([...s.key,...s.down,...s.scroll].map(t => Math.round(t*1000))) });
			compared.add(key);
		}
		rows.push({ task, rep, seed, multi, model:c.variant, pass:r.passed && !violations[c.id].length, total:r.elapsed,
			errors:r.calls.filter((q: any) => q.error).length, ...measure(r.inputs) });
	}
	rows.sort((a,b) => a.task.localeCompare(b.task) || a.rep-b.rep);
	writeFileSync(dirs[0] + "/paired.csv", ["task,rep,seed,model,pass,first_ms,median_gap_ms,total_ms,gaps,request_errors",
		...rows.map(r => [r.task,r.rep,r.seed,r.model,Number(r.pass),r.first,med(r.gaps),r.total,r.gaps.length,r.errors].join(","))].join("\n")+"\n");
	for (const multi of [false,true]) {
		const arm = rows.filter(r => r.multi === multi);
		if (!arm.length) continue;
		console.log(multi ? "Multi-app" : "Short", "seconds median/p90");
		for (const model of new Set(arm.map(r => r.model))) {
			const a = arm.filter(r => r.model === model), gaps = a.flatMap(r => r.gaps);
			const first = a.filter(r => r.first !== undefined).map(r => r.first);
			console.log(model, a.filter(r=>r.pass).length + "/" + a.length, "first", stats(first), "n", first.length,
				"gap", stats(gaps), "n", gaps.length, "total", stats(a.map(r => r.total)), "API errors", model === "skydive" ? "—" : a.reduce((s,r)=>s+(r.errors ?? 0),0));
		}
	}
}
