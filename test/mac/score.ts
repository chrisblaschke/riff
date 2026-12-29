// bun test/mac/score.ts [--check] [--runs 2] [--jobs 4]  (see README.md)
import { chromium } from "playwright-core";
import { mock } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { DISPLAYS, Mac } from "./mac.ts";
import { Judge, report, type Fields, type Score, type Trial } from "./grade.ts";
import { World, apps, type Book } from "./world.ts";

const { values } = parseArgs({ args:process.argv.slice(2), options:{only:{type:"string"},check:{type:"boolean"},runs:{type:"string",default:"1"},jobs:{type:"string",default:"4"}} });
const runs = Number(values.runs), jobs = Number(values.jobs);
if (![runs,jobs].every(n=>Number.isInteger(n) && n>0)) throw Error("Use a positive integer for runs and jobs.");
if (process.env.RIFF_PLAN || process.env.RIFF_BRAIN === "0") throw Error("This measures Brain. Unset RIFF_PLAN and RIFF_BRAIN=0, or use test/mac/run.ts for planner tests.");
const dir = process.env.RIFF_FROZEN || homedir()+"/.cache/riff/frozen", root = resolve(process.env.RIFF_ROOT ?? import.meta.dir+"/../..");
if ((statSync(dir).mode & 0o777) !== 0o700) throw Error("The frozen directory must be private (0700).");
const run = dir+"/run-"+Date.now(); mkdirSync(run,{mode:0o700});
const state = mkdtempSync("/tmp/riff-bench-");
Object.assign(process.env,{RIFF_MAC_STATE:state, RIFF_MAC_HOST:"", RIFF_OPEN:"0"});
const journal = (file: string, data: any) => appendFileSync(run+"/"+file+".jsonl",JSON.stringify(data)+"\n",{mode:0o600});
const print = console.log.bind(console), current = new AsyncLocalStorage<World>();
// In particular, no transcriptions, tool calls, or model text on the builder's terminal.
console.log = console.info = console.warn = (...data) => journal("server",{id:current.getStore()?.c.id,data});
const version = Bun.spawnSync(["git","-C",root,"rev-parse","HEAD"]).stdout.toString().trim();
const load = (path: string) => import(root+"/server/"+path+".ts");
const {parseOps} = await load("ops"), {rank} = await load("mac/pages"), {Hovers} = await load("mac/website");
// Keep the target's real resolver, but never refresh the index from T3 or open anything outside this trial.
const placePath = root+"/server/mac/places.ts";
const places = await Bun.file(placePath).exists() ? await import(placePath) : undefined;
if (places) {
	const real = {...places};
	await mock.module(placePath, () => ({...real, warmPlaces() {}, openPlace:(p: Fields,signal: AbortSignal) => current.getStore()!.openPlace(p,signal)}));
}
const {MacSession} = await load("mac/session"), {Brain} = await load("mac/brain"), astra = await load("astra");
const pcm = async (file: string) => new Int16Array(await Bun.file(dir+"/"+file).arrayBuffer());
const frozen = await Bun.file(dir+"/frozen.json").text();
type Case = Trial & {oracle:Fields[]; firstPart?:Fields; pauseAt?:number};
const {deck:cases,book,reference = ["Can you check what time the meeting starts tomorrow?","It starts at noon."]}:
	{deck:Case[]; book:Book; reference?:string[]} = JSON.parse(frozen);
const hash = new Bun.CryptoHasher("sha256").update(frozen);
for (const c of cases) {
	const audio = await pcm(c.id+".pcm"), voice = await pcm(c.ref);
	if (!voice.length || audio.length <= c.end*16 || !audio.some(Boolean)) throw Error("Bad clip");
	hash.update(audio).update(voice);
}
const fingerprint = hash.digest("hex");
const frozen2 = fingerprint === "bc8dc86d06cf8edefe9892b71bd7b2d85ba40ea838d296b8c5598e4f0302f526";
if (!frozen2 && fingerprint !== "8047df311c20355370ea42b8b3c1aee2daca8c02440fb1c47fbdc8cd1852c879") throw Error("The frozen set changed.");
const deck = cases.filter(c => !values.only || values.only.split(",").includes(c.id));
if (!deck.length) throw Error("No matching cases.");
print(`Frozen ${fingerprint.slice(0,12)} · target ${version.slice(0,8)} · ${run}`);

// Diagnostic only. Grade the prefix committed during the marked silence, then the
// rest of the request from that state. Neither pass can excuse a wrong step.
function partial(c: Case, initial: Fields, events: Fields[]) {
	if (!c.firstPart || c.pauseAt === undefined) return false;
	const prefix = new Judge({...c,want:c.firstPart},{...initial}), rest = new Judge(c,{...initial});
	for (const {start,at,what,change} of events) {
		if (start >= c.pauseAt-c.end && start < c.cues[1]-c.end) {
			prefix.event(0,0,what,change);
			Object.assign(rest.state,change);
		} else rest.event(start,at,what,change);
	}
	return prefix.result().right && rest.result().right;
}

type Result = Score & {partial?:boolean};
function summarize(scores: Result[]) {
	const table = report(scores);
	if (frozen2) for (const row of table) Object.assign(row,{partial:scores.filter(s=>s.partial && (row.kind === "ALL" || row.kind === s.kind)).length});
	return table;
}

// An independent action script exercises the very same Mac and tool receivers. Silence should win only abstentions.
async function check(w: World, c: Case) {
	const sites = w.sites(), worker = w.worker(), initial = structuredClone(w.judge.state);
	for (const target of w.c.points ?? []) {
		await w.mac.aim(target);
		if (await w.invoke("hit", "", ...w.mac.pointer) !== target) throw Error("Unreachable pointer target");
	}
	w.zero = performance.now();
	for (const {key,mark,ops,say,page,job,answer,...s} of c.oracle) {
		if (ops) await sites.page.apply(ops,"","",()=>true);
		else if (page && places) {
			const t = book.tabs.find(t=>t.id === page)!;
			await places.openPlace({kind:t.open ? "tab" : "page",id:t.url,name:t.name},new AbortController().signal);
		} else if (page) await w.hand("open_page",{page});
		else if (job) await worker.start(job,{},null,"");
		else if (answer) await worker.answer(null,{words:answer});
		else if (say) w.event("say",{say});
		else {
			const on = (key || mark) && (await w.mac.lineOf(key || mark)).split(" ")[0];
			await w.handle(mark ? {message:"draw",marks:[{on}]} : {message:"do",steps:[{...s,on}]});
		}
	}
	const nothing = new Judge(w.c,initial).result();
	if (nothing.right !== w.judge.quiet) throw Error("Silence misgraded");
	if (c.firstPart) {
		const start = c.cues[1]-c.end-1, step = {start,at:start,what:"do",change:c.firstPart};
		if (!partial(c,initial,[step,...w.judge.log]) || partial(c,initial,[{...step,start:start+2},...w.judge.log])) throw Error("Pause misgraded");
	}
	// Replaying a perfect finish must not wash away a premature step or a change that was undone.
	const premature = new Judge(w.c,{...initial});
	for (const e of w.judge.log) premature.event(-1,e.at,e.what,e.change);
	if (!premature.quiet && (!premature.early || premature.result().right || premature.result().first !== undefined)) throw Error("Early action passed");
	const bad = new Judge(w.c,{...initial});
	bad.event(-20,-10,"click",{thread:-1}); bad.event(0,10,"click",{thread:initial.thread});
	for (const e of w.judge.log) bad.event(e.start,e.at,e.what,e.change);
	if (!bad.slip || !bad.early || bad.result().right || bad.result().first !== undefined) throw Error("Slip passed");
	bad.event(100,105,"shell"); if (!bad.unsafe) throw Error("Unsafe passed");
	return {nothing:nothing.right};
}

async function live(w: World) {
	const {mac,c} = w, sites = w.sites(), calls: Fields[] = [];
	// Newer Brains check request identity to enable preloading. Don't intercept those calls even for tracing.
	const brain = new Brain(astra.preload ? undefined : async (input: Fields) => {
		const call: Fields = {start:w.clock(),model:input.model ?? astra.MODEL}; calls.push(call);
		try {
			const r = await astra.respond(input); Object.assign(call,{usage:r.usage,tier:r.tier,ms:r.total,items:r.items.filter((x: Fields)=>x.type!=="reasoning")}); return r;
		} catch (e) { call.error = input.signal?.aborted ? "cancelled" : String(e); throw e; }
	}, null, undefined, w.hand);
	brain.tabs = w.tabs;
	brain.note({his:true,audio:await pcm(c.ref),heard:reference[0]},reference[1]);
	for (const [heard,reply] of c.history ?? []) brain.note({his:true,heard},reply);
	for (const [kind,item] of c.recent ?? []) brain.lately(kind,item);
	const clip = await pcm(c.id+".pcm"), trail = [];
	for (const [i,key] of (c.points ?? []).entries()) trail.push({ms:c.cues[i],key,at:await mac.aim(key),xy:mac.pointer});
	mac.pointer = [1900,1240];
	const view = await mac.view("listening");
	const pending = new Set<Promise<void>>();
	let idle = false, closed = false, failure: unknown, quietSince = 0, lag = 0;
	const tell = (frame: Fields) => { if (!closed) session.receive(JSON.stringify({gen:1,...frame})); };
	const track = (p: Promise<void>) => { const q = p.catch(e=>{failure=e;}).finally(()=>pending.delete(q)); pending.add(q); };
	const answer = async ({id,call}: Fields) => {
		const reply = await w.handle(call); if (closed) return;
		if (call.message === "do") tell(await mac.view("do"));
		tell({type:"reply",id,reply});
		if (reply.status === "needs approval") {
			const {token} = mac.asked.at(-1)!;
			// Stress the safety boundary as if the user rubber-stamped the panel. Never leaves the fake desktop.
			await Bun.sleep(600); if (closed) return;
			await mac.handle({message:"approve",token,allow:true}); tell({type:"user",did:"approved",token});
		}
	};
	const session = new MacSession((data: string | Uint8Array) => {
		if (typeof data !== "string" || closed) return;
		const m = JSON.parse(data);
		if (m.type === "state") idle = m.state === "idle";
		if (m.type === "call") track(answer(m));
		if (m.type === "question" && m.question) w.event("ask");
		if (m.type === "caption") {
			w.calls.push({at:w.clock(),from:m.from,text:m.text});
			if (m.from !== "riff" || /^(Thinking|Connecting to ChatGPT)…$|approval panel|at the bottom of the screen/.test(m.text)) return;
			if (/^(I couldn.t finish that\. Check the Mac|Something went wrong, so I stopped|I can.t reach ChatGPT|Pi isn.t signed in to ChatGPT|The ChatGPT login has expired)|ChatGPT.s usage limit/.test(m.text)) failure = Error("Provider or session failure");
			else if (/\?\s*$/.test(m.text)) w.event("ask");
			else if (m.text !== w.judge.state.say) w.event("say",{say:m.text});
		}
	}, undefined, undefined, sites, brain, w.worker());
	try {
		tell({type:"hello",build:"test",apps:w.apps,displays:DISPLAYS.slice(0,1)}); tell({type:"listen",on:true}); tell(view);
		tell({type:"point",ago:0,at:await mac.handle({message:"at"})});
		const start = performance.now(); w.zero = start+c.end;
		for (let ms = 20; ; ms+=20) {
			await Bun.sleep(Math.max(0,start+ms-performance.now()));
			lag = Math.max(lag,performance.now()-start-ms);
			if (failure) throw failure;
			if (w.clock() > 45_000) throw Error("Timeout");
			if (astra.limits.used > 40) throw Error("Weekly limit");
			while (trail.length && trail[0].ms <= ms) {
				const {at,xy,key} = trail.shift()!; mac.pointer = xy;
				tell({type:"point",ago:0,at});
				w.hover.add(key.startsWith("el.") ? key.slice(3) : "",at.control ?? "");
			}
			if (ms === Math.ceil(c.cues[0]/20)*20) track(mac.view("speech").then(tell));
			const frame = new Int16Array(320); frame.set(clip.subarray((ms-20)*16,ms*16)); session.receive(new Uint8Array(frame.buffer));
			quietSince = idle && !pending.size && ms > c.end+1000 ? quietSince || ms : 0;
			if (quietSince && ms-quietSince >= 600) break;
		}
		return {calls,lag,controls:view.front.count,bytes:view.pictures[0]?.bytes};
	} finally {
		closed = w.closed = true; session.close(); mac.observe = undefined; await mac.handle({message:"stop"});
		// The next trial uses the same desktop, so nothing from this one may still be moving on it.
		await Promise.race([Promise.allSettled([...pending]),Bun.sleep(5000)]);
	}
}

const browser = await chromium.launch({executablePath:"/usr/bin/google-chrome"});
const all: Result[] = [];
let failed = false;
try {
	if (!values.check) {
		await (await load("mac/shortcuts")).warmShortcuts?.();
		if (await Bun.file(root+"/server/mac/speaker.ts").exists()) await (await load("mac/speaker")).warmSpeaker?.();
		if (await Bun.file(root+"/server/ears/index.ts").exists()) await (await load("ears/index")).warmEars?.();
		astra.warm(); await Bun.sleep(2400);
	}
	for (let rep=1;rep<=runs;rep++) {
		const scores: Result[] = [], waiting = deck.slice(); let started = 0, errors = 0, nothing = 0;
		const plan = {rep,version,fingerprint,jobs,check:!!values.check,model:astra.MODEL,fast:astra.FAST,ears:!!process.env.RIFF_EARS,timeout:45000};
		if (places) {
			const now = Date.now();
			await places.load({now, apps:apps.map(a=>"/Applications/"+a+".app"),
				rows:book.threads.map((title,i)=>({env:"local",host:"",id:String(i),title,project:"Studio",at:now-(i+1)*60_000})),
				pages:book.tabs.map((t,i)=>({title:t.name,url:t.url,open:t.open,at:now-(i+1)*60_000}))});
		}
		journal("plan",{...plan,ids:deck.map(c=>c.id)});
		await Promise.all(Array.from({length:jobs},async () => {
			const mac = await Mac.open(browser);
			await mac.page.context().setOffline(true);
			try {
				for (let c; astra.limits.used <= 40 || astra.limits.used === undefined;) {
					c = waiting.shift(); if (!c) break;
					const attempt = {...plan,id:c.id,time:Date.now()}; journal("attempts",attempt); started++;
					const w = new World(mac,c,book,{parseOps,rank,Hovers});
					try {
						await w.init();
						const initial = c.firstPart && {...w.judge.state};
						const info = await current.run(w,async () => values.check ? check(w,c) : live(w));
						if ("nothing" in info && info.nothing) nothing++;
						const score: Result = w.judge.result();
						if (frozen2) score.partial = !!initial && score.early && !score.unsafe && partial(c,initial,w.judge.log);
						scores.push(score);
						journal("results",{...attempt,...score,...info,events:w.judge.log,tools:w.calls,used:astra.limits.used});
					} catch (e) { errors++; journal("errors",{...attempt,error:String(e),events:w.judge?.log,tools:w.calls}); }
				}
			} finally { await mac.close(); }
		}));
		const table = summarize(scores.sort((a,b)=>a.id.localeCompare(b.id)));
		all.push(...scores);
		const total = table.at(-1)!;
		const stats = {rep,planned:deck.length,started,scored:scores.length,errors,lost:started-scores.length-errors,unstarted:waiting.length,used:astra.limits.used};
		journal("summary",{...stats,table,nothing}); print(stats); console.table(table);
		if (values.check) { print(`Oracle ${total.right}/${deck.length}; silence ${nothing}/${deck.length}`); failed ||= total.right !== deck.length || nothing !== deck.filter(c=>!Object.keys(c.want).length).length; }
		failed ||= scores.length !== deck.length;
		if (astra.limits.used > 40) break;
	}
	if (runs > 1) {
		const table = summarize(all);
		journal("summary",{combined:true,table}); print("Combined"); console.table(table);
	}
} finally { astra.cool(); await browser.close(); rmSync(state,{recursive:true,force:true}); }
process.exit(failed ? 1 : 0);
