// The Mac's one conversation, through the real session with a scripted Astra, Mac app, page and T3.
import { forGood } from "../server/mac/list.ts";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

mock.module("../server/vad.ts", () => ({ FRAME: 512, Vad: { create: async () => ({ async score(pcm: Int16Array) { return pcm[0] ? 1 : 0; }, reset() {} }) } }));
mock.module("../server/pocket.ts", () => ({ RATE: 24000, async *speak() {} }));
const { MacSession, echoed, trail, leaveMe, onlyLooks } = await import("../server/mac/session.ts");
const { Brain } = await import("../server/mac/brain.ts");
const { Speech } = await import("../server/speech.ts");
const { Worker, Unsure } = await import("../server/mac/worker.ts");
const { hand } = await import("../server/mac/hands.ts");

const reply = (items: object[], text = "") => ({ items, text, first: 0, total: 0, tier: "none", usage: undefined }) as any;
const call = (name: string, args = {}) => ({ type: "function_call", call_id: name + Math.random(), name, arguments: JSON.stringify(args) });
const until = async (f: () => unknown, ms = 3000) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await Bun.sleep(5); expect(!!f()).toBe(true); };
const click = { act: "click", on: "k1" }, URL = "https://a.test/";

type Round = object[] | string | ((items: any[], signal: AbortSignal) => Promise<object[] | string>);
/** `rounds` is what Astra answers, one after another. `does` is what the Mac app says to each batch of steps. */
function app(rounds: Round[], { does = () => "done" as any, page, worker, heard = "sample words", whose = "riff" as "riff" | "unsure" | "other", voice = "his" as "his" | "else" | "unknown", hands = [] as any[], front = { id: 4, app: "Google Chrome", url: URL } as any, brain: shared = undefined as any } : { brain?: any; does?: (n: number) => any; page?: any; worker?: any; heard?: string | Promise<string>; whose?: "riff" | "unsure" | "other"; voice?: "his" | "else" | "unknown"; hands?: any[]; front?: any } = {}) {
	const messages: any[] = [], sent: any[][] = [], batches: any[] = [];
	const mine = new Brain(async ({ items, signal }) => {
		sent.push(items); const r = rounds.shift(), v = typeof r === "function" ? await r(items, signal!) : r ?? "";
		return typeof v === "string" ? reply(v ? [{ type: "message", role: "assistant", content: [{ type: "output_text", text: v }] }] : [], v) : reply(v);
	}, null, async () => ({ words: await heard, voice, to: whose }), async (name, args) => { hands.push([name, args]); return { out: "ok" }; });
	mine.racing = false; const brain: InstanceType<typeof Brain> = shared ?? mine; if (shared) Object.assign(shared, { request: (mine as any).request, hear: mine.hear, hand: mine.hand });
	const state = { front, controls: ['k1 button "Save" [1,1 9x9]', 'k2 button "Next" [20,1 9x9]'] };
	const websites = page && { find: () => page.now?.() ?? page, intent: async () => undefined, approval: page.approval };
	const mac = new MacSession(data => {
		if (typeof data !== "string") return;
		const m = JSON.parse(data); messages.push(m);
		if (m.type !== "call") return;
		const answer = (r: object) => setTimeout(() => send({ type: "reply", id: m.id, reply: r }), 1);
		if (m.call.message === "see") { const window = { ...state.front }; if (m.call.address) return app.delay ? void setTimeout(() => answer({ window, address: true }), app.delay) : answer({ window, address: true }); answer({ window, complete: true, controls: state.controls }); }
		if (m.call.message === "look") answer({ pictures: [] });
		if (m.call.message === "draw") answer({ drawn: m.call.marks.length });
		if (m.call.message === "note") answer({ drawn: m.call.marks.length });
		if (m.call.message === "clear" && m.call.read) answer({ cleared: true });
		if (m.call.message === "do") { batches.push(m.call.steps); const status = does(batches.length); if (status !== "lost") answer({ status, left: 0, outcomes: [{ step: 0, status, ...(status === "needs approval" && { approval: "tok" }) }] }); }
	}, undefined, async () => undefined, websites, brain, worker);
	let gen = 1; const send = (m: object) => mac.receive(JSON.stringify({ gen, ...m }));
	const view = (n: number) => send({ type: "view", n, pictures: [], front: { window: state.front, controls: state.controls } });
	send({ type: "hello", displays: [], apps: [{ name: "Notes" }] }); send({ type: "listen", on: true }); if (app.onCall) send({ type: "company", on: true }); view(1);
	const frames = (n: number, loud: boolean) => { for (let i = 0; i < n; i++) mac.receive(new Uint8Array(640).fill(loud ? 7 : 0)); };
	return { brain, mac, send, view, state, frames, sent, batches, messages, hands, typed: (text: string) => send({ type: "typed", text }), say: () => { frames(30, true); frames(40, false); }, stop: () => { gen++; send({ type: "user", did: "stop" }); },
		captions: () => messages.filter(m => m.type === "caption").map(m => m.text), idle: () => until(() => messages.at(-1)?.type === "state" && messages.at(-1).state === "idle" || messages.findLast(m => m.type === "state")?.state === "idle"), outs: () => sent.at(-1)!.filter(x => x.type === "function_call_output").map(x => x.output as string) };
}
app.delay = 0; app.onCall = false;
afterEach(() => { app.onCall = false; });
function fakePage() {
	const p = { identity: {}, project: "p", tab: "t", url: URL, used: 1, edits: [] as string[], pick() {}, stop() {}, undo: () => true, pointing: () => "", describe: () => "PAGE @1", deliver: async () => true,
		async apply(ops: string, _w: string, _p: string, current: () => boolean) { if (!current()) return; p.edits.push(ops); return "Changed: it"; } };
	return p as typeof p & { now?: () => any };
}
const fakeWorker = (over = {}) => { const w = { stops: 0, jobs: [] as string[], answers: [] as string[], asked: undefined as any, busy: false, news: undefined, resume() {}, told() {}, stop() { w.stops++; return true; }, async start(_: string, _d: object, _s: AbortSignal, note: string) { w.jobs.push(note); }, async answer(_: object, a: any) { w.answers.push(a.words); }, ...over }; return w; };

test("a corrected vocal cue replaces a text plan; only a sound follow-up gets the reference", async () => {
	const ears = await import("../server/ears/index.ts");
	let words = "Add a layer";
	const local = spyOn(ears, "hear").mockImplementation(() => ({ close() {}, push: (_, __, ___, dip) => dip && Promise.resolve({ text: words, words: [{ text: words, ms: 0 }], final: true }) }));
	const burst = { act: "burst", on: "k1", grid: [8, 1], rows: { 0: "x." }, what: "Four accents" };
	const heard = Promise.withResolvers<string>();
	const a = app([[call("ask", { question: "Which layer?" })], [call("mac", { steps: [burst], last: true })], [call("mac", { steps: [click], last: true })], "OK", "OK"], { heard: heard.promise });
	const recordings = (n: number) => a.sent[n].at(-1).content.filter((p: any) => p.type === "input_audio");
	try {
		for (let i = 0; i < 64; i++) {
			const pcm = Int16Array.from({ length: 320 }, (_, j) => i % 16 < 10 ? 1 + 9000 * Math.cos(j * Math.PI / 40) : 1);
			a.mac.receive(new Uint8Array(pcm.buffer));
		}
		a.frames(35, false); await until(() => a.messages.some(m => m.type === "question" && m.question === "Which layer?"));
		heard.resolve([words, ...Array(4).fill("bop")].join(" "));
		await until(() => a.captions().some(t => t.includes("heard it play back")));
		expect(a.messages.findLast(m => m.type === "question")?.id).toBe(0);
		expect(a.batches.map(batch => batch[0].act)).toEqual(["burst", "click"]);
		expect(recordings(0)).toHaveLength(0); expect(recordings(1)).toHaveLength(1);
		expect(JSON.stringify(a.sent[1])).toContain("MEASURED");
		expect(a.outs().join()).toContain("Burst sent, not verified");
		expect(JSON.stringify(a.sent[2].at(-1))).toContain("SCREEN");
		(a.brain as any).hear = async () => ({ words, voice: "his", to: "riff" });
		words = "Softer"; a.say(); await until(() => a.sent.length === 4); await a.idle();
		expect(recordings(3)).toHaveLength(2);
		words = "Show settings"; a.say(); await until(() => a.sent.length === 5);
		expect(recordings(4)).toHaveLength(0); expect(JSON.stringify(a.brain.log())).not.toContain("input_audio");
	} finally { a.mac.close(); local.mockRestore(); }
});

test("asked to stop listening, Riff mutes him", async () => {
	expect(["Ignore me.", "Riff, ignore me for a minute", "Hold on, I'm talking to someone else.", "Mute my mic please", "I'm not talking to you"].every(w => leaveMe.test(w))).toBe(true);
	expect(["Ignore that.", "Mute", "Tell him I'm talking to someone else tomorrow", "Ignore me and open Mail"].some(w => leaveMe.test(w))).toBe(false);
	const a = app([]); a.typed("ignore me"); await until(() => a.messages.some(m => m.type === "muted" && m.on)); a.mac.close(); expect(a.sent.length).toBe(0);
	const b = app([[call("wait")]], { heard: "Mute yourself." }); b.say(); await until(() => b.messages.some(m => m.type === "muted" && m.on)); b.mac.close(); // only the second listen made it out
});
test("only plain reading skips the wait for his exact words", () => {
	for (const c of ["ls -la ~/code", "rg -n foo src | head -20", "git -C ~/x log --oneline 2>/dev/null", "cd ~/x && git status"]) expect([c, onlyLooks(c)]).toEqual([c, true]);
	for (const c of ["rm -rf x", "ls; rm x", "find . -delete", "cat a > b", "git push", "echo $(rm x)", "ls & rm x", "sed -i s/a/b/ x", "journalctl --vacuum-size=1M", "git diff --output=x", "file -C -m magic", "rg --pre=x y", "git log --ext-diff", "git grep -Ovim x", "find . '-delete'", "ls\nrm x"]) expect([c, onlyLooks(c)]).toEqual([c, false]);
});
test("muting in mid-sentence drops the half that got through", async () => {
	const a = app([[call("mac", { steps: [click], last: true })]]); a.frames(20, true); await until(() => a.messages.some(m => m.state === "hearing"));
	a.send({ type: "muted", on: true }); a.frames(60, false); await Bun.sleep(80); a.mac.close(); expect(a.batches).toEqual([]);
	const b = app([[call("mac", { steps: [click], last: true })]]); b.frames(30, true); b.frames(40, false); b.send({ type: "muted", on: true }); await Bun.sleep(100); b.mac.close(); expect(b.sent.length).toBe(0); // not looked at yet
});

// ---- found in review
const {Engine} = await import('../server/engine.ts')
const {SitePage}=await import('../server/apps/site.ts')
const {mkdtemp} = await import('node:fs/promises')
test("hand failure",async()=>{
 const path=`/tmp/riff-hand-${process.pid}`;await Bun.write(path,'old');
 const a=app([[call('edit',{path,old:'missing',new:'new'}),call('bash',{command:'exit 9'}),call('write',{path,content:'FOLLOWUP EXECUTED'})],"done"]);
 (a.brain as any).hand=hand;
 a.typed('change old to new, run the check, then write on success');await until(()=>a.sent.length===2);
 a.mac.close();expect(await Bun.file(path).text()).toBe("old")
})
test("question after onset",async()=>{
 const worker=fakeWorker();const a=app([[call('answer_job',{answer:'yes'})],'done'],{worker,heard:'Yes.'})
 a.frames(24,true);await until(()=>a.messages.some(m=>m.state==='hearing'));expect(a.sent.length).toBe(0)
 worker.asked={requestId:'q',id:'1',question:'Delete?',options:[]};(worker as any).onNews({kind:'question',asked:worker.asked,text:'Delete?'})
 a.frames(40,false);await until(()=>a.sent.length===2);
 a.mac.close();expect(worker.answers).toEqual([])
})
test("two uncertain clicks",async()=>{
 const m=(on:string)=>[call("mac",{steps:[{act:'click',on}]})]
 const a=app([m("k1"),m("k2"),m("k1"),"done"],{does:n=>{a.state.controls=[...a.state.controls,'k'+(n+2)+' staticText "count '+n+'" [30,1 9x9]'];return n<3?"couldn't confirm":"done"}})
 a.typed("save it and go to the next page");await until(()=>a.sent.length===4);a.mac.close();expect(a.batches.length).toBeLessThanOrEqual(2)
})
test("end while accepted by T3 and waiting for reply",async()=>{
 const ack=Promise.withResolvers(),calls:string[]=[];
 const worker=new Worker({t3:{async call(name:string,args:any){
 calls.push(name)
 if(name==="t3_project_list")return {projects:[{workspaceRoot:process.env.RIFF_WORKER_ROOT ?? process.env.HOME,id:'p'}]}
 if(name==="t3_thread_launch")return ack.promise
 if(name==="t3_thread_wait")return new Promise(()=>{})
 return {}
 }}, pending:async()=>undefined} as any,null,5,[1])
 const a=app([[call('job',{task:'test'})],"done"],{worker});a.typed('test');await until(()=>calls.includes('t3_thread_launch'))
 a.stop();a.send({type:'listen',gen:2,on:false});ack.resolve({threadId:'t',runId:'r'});await Bun.sleep(50);a.mac.close();expect(calls).not.toContain("t3_thread_interrupt")
})
test("stop after lost reply during running job",async()=>{
 let down=false;const calls:string[]=[];
 const worker=new Worker({t3:{async call(name:string,args:any){
 calls.push(name)
 if(name==="t3_project_list")return {projects:[{workspaceRoot:process.env.RIFF_WORKER_ROOT ?? process.env.HOME,id:'p'}]}
 if(name==="t3_thread_launch")return {threadId:'t',runId:'r'}
 if(name==="t3_thread_wait")return new Promise(()=>{})
 if(name==="t3_thread_send")down=true;
 if(down)throw Error('not connected')
 return {thread:{},items:[]}
 }},pending:async()=>undefined} as any,null,5,[1])
 const s=new AbortController().signal
 await worker.start("a",{},s);await worker.start("b",{},s).catch(()=>{});down=false;worker.stop();
 await Bun.sleep(50);expect(calls).toContain("t3_thread_interrupt")
})
test('switch pages mid-sentence with stale push at onset',async()=>{
 const p1=fakePage(),p2=fakePage();p2.url="https://b.test/";
 let p=p1;p1.now=()=>p
 const a=app([[call("page",{ops:'text @2 "bye"',last:true})],"sorry."],{page:p1});
 a.send({type:'view',n:2,ago:8500,pictures:[],front:{window:a.state.front,controls:a.state.controls}})
 a.frames(20,true);await until(()=>a.messages.some(m=>m.state==='hearing'))
 a.send({type:'view',why:'speech',n:3,pictures:[],front:{window:a.state.front,controls:a.state.controls}})
 a.frames(10,true);await Bun.sleep(5)
 a.state.front={...a.state.front,url:p2.url};p=p2;a.view(4);
 a.frames(15,true);a.frames(35,false);await until(()=>a.sent.length>0);await Bun.sleep(25)
 a.mac.close();expect(p2.edits).toEqual([])
})
test('saved page undo after stop',async()=>{
 const dir=await mkdtemp("/tmp/riff-proj-"),file=dir+'/index.html'
 await Bun.write(file,'<main class="wrap">\n  <h1 class="title">Hello</h1>\n  <p class="lede">Words</p>\n</main>\n');
 const page=new SitePage({id:"t",name:"t",root:dir,origins:[]},dir);page.tab='1'
 const el={id:'2',tag:'h1',cls:'title',text:'Hello',html:'<h1 class="title">Hello</h1>',url:'/',nth:[0,1],chain:[]};
 const e=await Engine.create(dir,(m:any)=>{if(m.type==='query')queueMicrotask(()=>page.receive({type:'reply',ask:m.ask,facts:m.ops.map(()=>({el,n:1,from:'Hello'}))}))},undefined,page)
 const result=await e.apply('text @2 "bye"','bye','',{},new AbortController().signal)
 await Bun.sleep(120)
 const saved=await e.stopMac()
 const undo=e.undoMac();await Bun.sleep(50);page.close();expect(undo).toBe("bye")
})
test('still commits after queue changes tabs',async()=>{
 const dir=await mkdtemp("/tmp/riff-page-")
 const e=await Engine.create(dir,()=>{});e.page.save=async()=>{}
 const p=fakePage();p.apply=(async(ops:string,w:string,pointing:string,current:()=>boolean,signal:AbortSignal)=>{if(!current())return;return e.apply(ops,w,pointing,{},signal,current)}) as any
 const a=app([[call("page",{ops:'css h1 {color: red}',last:true})],"sorry"],{page:p})
 e.edit('slider','css h1 {color: blue}',false)
 a.typed('make it red');await until(()=>e.layers.length===2&&e.layers[1].done)
 a.state.front={id:4,app:"Google Chrome",url:"https://b.test/"};a.view(2)
 e.edit("slider","css h1 {color: blue}",true)
 await Bun.sleep(55);a.mac.close();e.stop();expect(e.past.map(x=>x.heard)).not.toContain('make it red')
})
test("saved message for pending page B actually for A",async()=>{
 const page=fakePage()
 const a=app([[call('page',{ops:'red',last:true})],[call('page',{ops:'blue',last:true})]],{page})
 a.typed("red");await until(()=>page.edits.length===1)
 a.typed("blue");await until(()=>page.edits.length===2)
 a.mac.pageEvent("p","t",{type:'site',n:1,state:'saved'})
 await Bun.sleep(5);a.mac.close();expect(a.captions()).not.toContain("Saved: “blue”")
})

const asking = (say: any) => say.messages.some((m: any) => m.options?.length);
const talk = (a: any, n = 30) => { a.frames(n, true); a.frames(40, false); };
test("after one refused yes, only a click counts, however it's asked again", async () => {
	const run = [call("bash", { command: "rm x" })], card = [call("ask", { question: "Click to confirm: go ahead?", options: ["Go ahead", "No"] })];
	const a = app(["Delete all five photos?", run, card, run, card, run, "Gone."], { heard: "Yes." });
	a.typed("tidy up"); await until(() => a.captions().includes("Delete all five photos?")); a.say();
	await until(() => asking(a)); const first = a.sent.length; a.say(); await until(() => a.sent.length === first + 2); await Bun.sleep(30); expect(a.hands).toEqual([]);
	a.send({ type: "choice", id: a.messages.findLast((m: any) => m.options?.length).id, n: 0 }); await until(() => a.hands.length === 1);
	for (const heard of ["Delete them all.", "Uh, well, go right ahead and delete those then, please.", "Yes, go ahead and delete all of those for me."]) {
		const b = app(["What should I do with the duplicates?", run, "Click."], { heard }); b.typed("tidy up"); await until(() => b.captions().includes("What should I do with the duplicates?"));
		b.say(); await until(() => b.captions().includes("Click.")); expect(b.hands).toEqual([]);
	}
});
test("T3's own question decides whether a yes to it needs a click", async () => {
	for (const [question, options, voice, answers] of [["Delete all the photos?", [], "unknown", 0], ["Which way?", ["Delete all", "Keep"], "his", 0], ["Which color?", ["Red", "Blue"], "his", 1], ["Which copy should I keep?", ["First", "Second"], "his", 0]] as const) {
		const worker = fakeWorker({ asked: { requestId: "q", id: "1", question, options: [...options] } }), a = app([question.includes("copy") ? "Keep the first and delete the second?" : "It's sunny.", [call("answer_job", { answer: "yes" })], "End."], { worker, heard: "Yes.", voice });
		a.typed("what's the weather"); await until(() => a.captions().some(c => /sunny|second/.test(c))); a.say(); await until(() => a.captions().includes("End.")); expect(worker.answers.length).toBe(answers);
	}
});
test("going on after a pause keeps the page and the question from when he began", async () => {
	const worker = fakeWorker(), p1 = fakePage(), p2 = fakePage(); p2.url = "https://b.test/"; let p = p1; p1.now = () => p;
	const a = app([[call("wait")], [call("page", { ops: "x" })], [call("answer_job", { answer: "yes" })], "End."], { page: p1, worker, whose: "unsure" });
	talk(a); await until(() => a.sent.length === 1); await Bun.sleep(20);
	a.state.front = { ...a.state.front, url: p2.url }; p = p2; a.view(2); worker.asked = { requestId: "q", id: "1", question: "Which color?", options: [] };
	talk(a); await until(() => a.captions().includes("End.")); expect([p1.edits, p2.edits, worker.answers]).toEqual([[], [], []]);
});
let launched = "";
test("Stop while a lost job is being looked for stops that job", async () => {
	const calls: string[] = [], look = Promise.withResolvers<any>(); let down = true;
	const worker = new Worker({ t3: { async call(name: string, args: any = {}) { if (/launch|send/.test(name)) launched = args.message;
		calls.push(name);
		if (name === "t3_project_list") return { projects: [{ id: "o", workspaceRoot: process.env.RIFF_WORKER_ROOT ?? process.env.HOME }] };
		if (name === "t3_thread_launch") throw Error("socket closed");
		if (name === "t3_thread_list") { if (down) throw Error("socket closed"); return look.promise; }
		if (name === "t3_thread_wait") return new Promise(() => {});
		return { thread: {}, items: [{ type: "user_message", runId: "r", text: launched }] };
	} }, pending: async () => undefined } as any, null, 5, [1]), signal = new AbortController().signal;
	await worker.start("a", {}, signal).catch(() => {}); down = false; calls.length = 0;
	const next = worker.start("b", {}, signal).catch(() => {}); await until(() => calls.includes("t3_thread_list"));
	expect(worker.stop()).toBe(true); look.resolve({ threads: [{ threadId: "t", latestRunId: "r" }] }); await next;
	expect(calls).toContain("t3_thread_interrupt"); expect(calls).not.toContain("t3_thread_launch"); expect(worker.busy).toBe(false);
});
test("someone else can't change the page or click", async () => {
	const page = fakePage(), a = app([[call("page", { ops: "x", last: true })]], { page, voice: "else", whose: "other" }); a.say(); await until(() => a.sent.length === 1); await Bun.sleep(60);
	const b = app([[call("mac", { steps: [click], last: true })]], { voice: "else", whose: "other" }); b.say(); await until(() => b.sent.length === 1); await Bun.sleep(60);
	expect([page.edits.length, b.batches.length]).toEqual([0, 0]);
	const c = app([[call("mac", { steps: [click], last: true })]], { heard: "", voice: "unknown", whose: "unsure" }); c.say(); await until(() => c.batches.length === 1); // no caption is no reason to refuse him
});
test("on a call, someone else isn't read to or answered", async () => {
	app.onCall = true;
	const a = app([async () => { await Bun.sleep(30); return [call("read", { path: "/x" })]; }, "The secret is 5."], { voice: "else" }); a.say(); await until(() => a.sent.length >= 1); await Bun.sleep(120);
	expect([a.hands.length, a.captions().some(c => c.includes("secret"))]).toEqual([0, false]);
});
test("an old recording of him can say it's him, but not that it isn't", async () => {
	const verdict = (minutes: number, voice: "his" | "else") => { const b = new Brain(undefined, null, async (_, { voice: v }) => ({ words: "hi", voice: v.length ? voice : "unknown", to: "riff" })); b.turns = [{ at: Date.now() - minutes * 60_000, his: true, audio: new Int16Array(20_000), items: [] }]; return b.listen(new Int16Array(20_000), "", new AbortController().signal); };
	expect(await verdict(5, "else")).toMatchObject({ voice: "else" }); expect(await verdict(40, "else")).toMatchObject({ voice: "unknown", old: "else" }); expect(await verdict(40, "his")).toMatchObject({ voice: "his" });
});
test("on a call, half an hour on, someone else's command needs his click, and their voice isn't kept as his", async () => {
	app.onCall = true;
	const a = app([[call("bash", { command: "rm x" })], "Click to confirm."], { voice: "else", heard: "Delete it now." }), old = Date.now() - 40 * 60_000;
	a.brain.turns.push({ at: old, his: true, audio: new Int16Array(48_000).fill(900), heard: "open Notes", items: [] }); a.say(); await until(() => a.captions().includes("Click to confirm."));
	expect([a.hands.length, a.brain.needsClick, a.brain.turns.filter(t => t.his).length]).toEqual([0, true, 1]);
});
test("a step that was written but never tried, as the one before failed, isn't reported as done", async () => {
	const sent: any[][] = [], brain = new Brain(async ({ items, onCall }) => {
		sent.push(items); if (sent.length > 1) return reply([], "It failed.");
		onCall!({ id: "r", name: "read", args: "{}", whole: true }, 0); onCall!({ id: "m", name: "mac", args: `{"steps":[${JSON.stringify(click)},`, whole: false }, 1);
		await Bun.sleep(20); throw Error("ChatGPT stream stalled");
	}, null); brain.racing = false; let clicks = 0;
	await brain.run({ typed: "x", at: 0, items: [] }, [], { read: async () => ({ out: "No.", failed: true }), mac: async () => { clicks++; return { out: "Clicked." }; } }, Promise.resolve(), new AbortController().signal);
	expect(clicks).toBe(0); expect(sent[1].at(-1)).toMatchObject({ call_id: "m", output: expect.stringContaining("Not done") });
});
test("undo stays on the page in front, and Saved names the right project's edit", async () => {
	const e = await Engine.create(await mkdtemp("/tmp/riff-undo-"), () => {}), s = new AbortController().signal; e.page.save = async () => {};
	await e.apply("css h1 { color: red }", "red", "", {}, s, undefined, "a"); await e.apply("css h1 { color: blue }", "blue", "", {}, s, undefined, "b");
	expect([e.undoMac("b"), e.undoMac("b"), e.undoMac("a")]).toEqual(["blue", undefined, "red"]); e.stop();
	const one = Object.assign(fakePage(), { owns: () => true }), two = Object.assign(fakePage(), { owns: () => true, project: "q" }); let p = one; (one as any).now = () => p;
	const a = app([[call("page", { ops: "x", last: true })], [call("page", { ops: "y", last: true })]], { page: one });
	a.typed("first"); await until(() => one.edits.length === 1); await Bun.sleep(10); p = two; a.typed("second"); await until(() => two.edits.length === 1);
	a.mac.pageEvent("p", "t", { type: "site", n: 1, state: "saved" }); await until(() => a.captions().includes("Saved: “first”"));
});

test("a finished request isn't left waiting, and only his own voice overrules ignore", async () => {
	const go = [call("mac", { steps: [click], last: true })];
	const a = app([[call("wait")], go], { voice: "unknown" }); a.say(); await until(() => a.batches.length === 1);
	const b = app([[call("ignore")], go]); b.say(); await until(() => b.batches.length === 1);
	const c = app([[call("ignore")], go], { voice: "unknown" }); c.say(); await until(() => c.captions().some(x => x.includes("sure that was for me"))); expect(c.batches).toEqual([]);
	const d = app([[call("ignore")], go], { voice: "else" }); d.say(); await until(() => d.sent.length === 1); await Bun.sleep(60); expect([d.batches.length, d.sent.length, d.captions().some(x => x.includes("sure that was"))]).toEqual([0, 1, false]);
	const f = app([[call("ignore")]], { voice: "unknown", heard: "Delete this one. Actually, never mind." }); f.say(); await until(() => f.sent.length === 1); await Bun.sleep(60); expect(f.captions()).toEqual(["Delete this one. Actually, never mind."]);
	const e = app([[call("wait")], go], { whose: "unsure" }); e.say(); await until(() => e.sent.length === 1); await Bun.sleep(60); expect(e.sent.length).toBe(1);
});

test("reconnecting doesn't lift a needed click", async () => {
	const run = [call("bash", { command: "rm x" })], a = app(["Delete all five photos?", run, "Click to confirm."], { heard: "Yes." });
	a.typed("tidy up"); await until(() => a.captions().includes("Delete all five photos?")); a.say(); await until(() => a.captions().includes("Click to confirm.")); a.mac.close();
	const b = app([run, "Click."], { heard: "Yes.", brain: a.brain }); b.say(); await until(() => b.captions().includes("Click.")); expect(b.hands.length + a.hands.length).toBe(0);
});
test("Stop holds for a lost job even if a reconnect finds it first, or Riff restarts", async () => {
	for (const restart of [false, true]) {
		const path = `/tmp/riff-worker-${process.pid}-${restart}`, calls: string[] = []; let there = false, looks = 0;
		const dir = { t3: { async call(name: string, args: any = {}) { if (/launch|send/.test(name)) launched = args.message;
			calls.push(name);
			if (name === "t3_project_list") return { projects: [{ id: "o", workspaceRoot: process.env.RIFF_WORKER_ROOT ?? process.env.HOME }] };
			if (name === "t3_thread_launch") throw Error("socket closed");
			if (name === "t3_thread_list") { if (!there && !looks) throw Error("socket closed"); looks--; return { threads: there ? [{ threadId: "t", latestRunId: "r" }] : [] }; }
			if (name === "t3_thread_wait") return new Promise(() => {});
			return { thread: {}, items: [{ type: "user_message", runId: "r", text: launched }] };
		} }, pending: async () => undefined } as any;
		const w = new Worker(dir, path, 5, [5, 40]); await w.start("a", {}, new AbortController().signal).catch(() => {});
		looks = 1; expect(w.stop()).toBe(true); await Bun.sleep(15); there = true;
		const next = restart ? new Worker(dir, path, 5, [5, 40]) : w; next.resume();
		await until(() => calls.includes("t3_thread_interrupt")); await Bun.sleep(10); expect([next.busy, calls.includes("t3_thread_wait")]).toEqual([false, false]); rmSync(path, { force: true });
	}
});

test("a T3 option he picks by place needs a click for any command, and a click on No settles it", async () => {
	const worker = fakeWorker({ asked: { requestId: "q", id: "1", question: "What about the duplicates?", options: ["Delete them", "Keep them"] } });
	for (const name of ["bash", "job"]) {
		const a = app([[call(name, { command: "rm x", task: "delete" })], "Click."], { worker, heard: "Go with the first one." }); a.say(); await until(() => a.captions().includes("Click.")); expect([a.hands.length, worker.jobs.length]).toEqual([0, 0]);
	}
	const b = app(["Delete them?", [call("bash", { command: "rm x" })], [call("ask", { question: "Click to confirm: delete?", options: ["Yes", "No"] })], "Left alone."], { heard: "Yes." });
	b.typed("tidy"); await until(() => b.captions().includes("Delete them?")); b.say(); await until(() => asking(b)); expect(b.brain.needsClick).toBe(true);
	b.send({ type: "choice", id: b.messages.findLast((m: any) => m.options?.length).id, n: 1 }); await until(() => b.captions().includes("Left alone.")); expect(b.brain.needsClick).toBe(false);
});
test("a clear request for T3 needs no click, whatever was asked before, and a click that is asked for sends what he had said", async () => {
	const said = "The setting only hides the sidebar, so send that to the thread.", job = [call("job", { thread: "last" })];
	const keeps = () => { const w: any = fakeWorker(); w.start = async (words: string, _d: object, _s: AbortSignal, note?: string) => { w.jobs.push(words); w.notes = note; }; return w; }, worker = keeps(), a = app(["Delete the old one?", job, "Sent."], { worker, heard: said });
	a.typed("tidy up"); await until(() => a.captions().includes("Delete the old one?")); a.brain.needsClick = true; a.say(); await until(() => worker.jobs.length === 1); expect(JSON.stringify(worker.jobs)).toContain("only hides the sidebar"); a.mac.close();
	const w = keeps(), b = app([[call("ask", { question: "Click to confirm: send it?", options: ["Confirm", "Cancel"] })], job, "Sent."], { worker: w, heard: said }); b.say(); await until(() => asking(b));
	b.send({ type: "choice", id: b.messages.findLast((m: any) => m.options?.length).id, n: 0 }); await until(() => w.jobs.length === 1);
	expect(JSON.stringify(b.sent)).toContain("HE CLICKED: Option 1"); expect(w.jobs).toEqual([said]); expect(w.notes).toContain('He clicked "Confirm"'); b.mac.close();
	const long = "The setting was only meant for the sidebar, so, yeah, I mean, everything else should still show up there, and the other one just hasn't been on.", v = keeps(), l = app(["Should I send that?", job, "Sent."], { worker: v, heard: long });
	l.typed("tidy up"); await until(() => l.captions().includes("Should I send that?")); l.say(); await until(() => v.jobs.length === 1); l.mac.close();
	for (const heard of ["Hey Riff, yes, get rid of the old one for me.", "Please go ahead and send that to them now.", "Tell the thread to delete all of the old ones."]) {
		const w = keeps(), c = app(["Delete the old one?", job, "Click."], { worker: w, heard }); c.typed("tidy up"); await until(() => c.captions().includes("Delete the old one?")); c.say(); await until(() => c.captions().includes("Click.")); expect([heard, w.jobs.length]).toEqual([heard, 0]); c.mac.close();
	}
});
test("a stopped job stays on record until it has really stopped", async () => {
	const path = `/tmp/riff-worker-${process.pid}-halt`, calls: string[] = []; let down = true, stuck = true;
	const dir = { t3: { async call(name: string, args: any = {}) { if (/launch|send/.test(name)) launched = args.message;
		calls.push(name);
		if (name === "t3_project_list") return { projects: [{ id: "o", workspaceRoot: process.env.RIFF_WORKER_ROOT ?? process.env.HOME }] };
		if (name === "t3_thread_launch" || name === "t3_thread_list" && down) throw Error("socket closed");
		if (name === "t3_thread_list") return { threads: [{ threadId: "t", latestRunId: "r" }] };
		if (name === "t3_thread_interrupt" && stuck) throw Error("socket closed");
		if (name === "t3_thread_wait") return new Promise(() => {});
		return { thread: {}, items: [{ type: "user_message", runId: "r", text: launched }] };
	} }, pending: async () => undefined } as any, stops = () => calls.filter(c => c === "t3_thread_interrupt").length;
	const w = new Worker(dir, path, 5, [1]); await w.start("a", {}, new AbortController().signal).catch(() => {}); down = false;
	w.stop(); await until(() => stops() === 1); await Bun.sleep(10); expect(w.stop()).toBe(true); await until(() => stops() === 2); await Bun.sleep(10); stuck = false;
	new Worker(dir, path, 5, [1]).resume(); await until(() => stops() === 3); await Bun.sleep(10); expect(calls).not.toContain("t3_thread_wait");
	new Worker(dir, path, 5, [1]).resume(); await Bun.sleep(20); expect(stops()).toBe(3); rmSync(path, { force: true });
});

// ---- finding pages, and never leaving him in silence
import { screenAt, windowScreen } from "../server/mac/session.ts";

test("after a link opens, Chrome on the right beats the pointer's left display", () => {
	const displays = [{ id: 8, frame: [-1920, 0, 1920, 1080] }, { id: 5, frame: [0, -80, 1512, 982] }];
	const view = { front: { window: { app: "Google Chrome", frame: [-10, 20, 1490, 810] } }, pictures: [{ display: 8, pointerInPicture: [50, 60] }, { display: 5 }] };
	expect(windowScreen(displays, view)).toBe(5);
	expect(windowScreen(displays, { front: { window: { frame: [-1800, 50, 1500, 800] } } })).toBe(8);
});
import { rank, words } from "../server/mac/pages.ts";
test("a page is found by its title, its address or what it says", () => {
	const now = Date.now(), day = 86_400_000, pages = [
		{ url: "https://a.ts.net/research", title: "Research", text: "Our method. The six rules of baking.", at: now - 9 * day },
		{ url: "https://a.ts.net/rules", title: "Light ruled paper", at: now }, { url: "https://b.test/fern-guide.html", title: "Guide", at: now - day },
		{ url: "https://c.test/", title: "Garden plots", at: now, open: true }, ...Array.from({ length: 30 }, (_, i) => ({ url: `https://x.test/${i}`, title: `Six things about ${i}`, at: now }))];
	const first = (q: string) => rank(q, pages, now)[0]?.url;
	expect(["the website with the six rules", "website with 6 rules", "fern page", "garden plot site", "zzz"].map(first)).toEqual(["https://a.ts.net/research", "https://a.ts.net/research", "https://b.test/fern-guide.html", "https://c.test/", undefined] as any);
	expect(words("Categories, six")).toEqual(words("category 6"));
});
test("on a call, opening a page takes one tool, and someone else can't", async () => {
	app.onCall = true;
	const a = app([[call("find_page", { query: "six rules" })], [call("open_page", { page: "wabc123", last: true })]]); a.brain.tabs = () => "Plots — w1"; a.say(); await until(() => a.hands.length === 2);
	expect(a.hands.map((h: any) => h[0])).toEqual(["find_page", "open_page"]); expect(JSON.stringify(a.sent[0])).toContain("OPEN TABS IN CHROME (data)\\nPlots — w1");
	const b = app([async () => { await Bun.sleep(20); return [call("open_page", { page: "wabc123", last: true })]; }], { voice: "else" }); b.say(); await until(() => b.sent.length === 1); await Bun.sleep(50); expect(b.hands).toEqual([]);
});
test("a long search says what it's doing once, then has to come to an answer", async () => {
	const slow = async () => { await Bun.sleep(60); return [call("bash", { command: "rg x", doing: "Checking the logs" })]; };
	const a = app([slow, slow, slow, "I couldn't find it."]); a.brain.silence = 90; a.brain.patience = 100; a.say(); await until(() => a.captions().includes("I couldn't find it."));
	expect(a.captions().filter(c => c === "Checking the logs.").length).toBe(1);
	expect(a.sent.map(s => JSON.stringify(s).includes("He has been waiting"))).toEqual([false, false, true, true]);
	const b = app([slow], { whose: "other" }); b.brain.silence = 20; b.say(); await until(() => b.sent.length === 1); await Bun.sleep(120); expect(b.captions().some(c => /Checking|Thinking/.test(c))).toBe(false);
	const c = app([[call("mac", { steps: [click] })], async () => { await Bun.sleep(80); return "Done."; }]); c.brain.silence = 30; c.say(); await until(() => c.captions().includes("Done.")); expect(c.messages.some(m => m.doing === "Thinking…")).toBe(false);
});
function t3(over: (name: string, args: any) => any = () => undefined) {
	const calls: [string, any][] = [], runs: Record<string, string> = {}; let n = 0;
	return { calls, runs, stops: () => calls.filter(c => c[0] === "t3_thread_interrupt").map(c => c[1].runId), dir: { t3: { async call(name: string, args: any) {
		calls.push([name, args]); const r = await over(name, args); if (r) return r;
		if (name === "t3_project_list") return { projects: [{ id: "o", workspaceRoot: process.env.RIFF_WORKER_ROOT ?? process.env.HOME }] };
		if (/launch|send/.test(name)) { runs["r" + ++n] = "running"; return { threadId: "t", runId: "r" + n }; }
		if (name === "t3_thread_wait") return new Promise(() => {});
		return { thread: {}, items: [], recentRuns: Object.entries(runs).map(([runId, status]) => ({ runId, status })) };
	} }, pending: async () => undefined } as any };
}
test("a Stop T3 never confirmed is tried again, for that run only", async () => {
	const path = `/tmp/riff-worker-${process.pid}-again`; let down = true; const go = new AbortController().signal;
	const t = t3(name => { if (name === "t3_thread_interrupt" && down) throw Error("socket closed"); });
	const w = new Worker(t.dir, path, 5, [1]); await w.start("a", {}, go); expect(w.stop()).toBe(true); await until(() => t.stops().length === 1); await Bun.sleep(10);
	expect(w.stop()).toBe(true); await until(() => t.stops().length === 2); await Bun.sleep(10); 	down = false; t.stops(); const before = t.stops().length; new Worker(t.dir, path, 5, [1]).resume(); await until(() => t.stops().length > before); expect(t.stops().slice(1).every(r => r === "r1")).toBe(true);
	await Bun.sleep(10); const done = t.stops().length; new Worker(t.dir, path, 5, [1]).resume(); await Bun.sleep(20); expect(t.stops().length).toBe(done); rmSync(path, { force: true });
	// It had stopped after all, and only the reply was lost. What he started since isn't touched.
	const u = t3(name => { if (name === "t3_thread_interrupt") throw Error("socket closed"); }), v = new Worker(u.dir, path, 5, [1]); await v.start("a", {}, go); u.runs.r1 = "interrupted"; v.stop(); await until(() => u.stops().length === 1); await Bun.sleep(10); u.runs.byHand = "running";
	new Worker(u.dir, path, 5, [1]).resume(); await Bun.sleep(20); expect(u.stops().length).toBe(1); rmSync(path, { force: true });
});
test("Stop as the launch is confirmed holds even if the interrupt fails", async () => {
	const path = `/tmp/riff-worker-${process.pid}-launch`, sent = Promise.withResolvers<void>(); let down = true;
	const t = t3(async name => { if (name === "t3_thread_launch") await sent.promise; if (name === "t3_thread_interrupt" && down) throw Error("socket closed"); });
	const w = new Worker(t.dir, path, 5, [1]), started = w.start("a", {}, new AbortController().signal).catch(() => {}); await until(() => t.calls.some(c => c[0] === "t3_thread_launch")); w.stop(); sent.resolve(); await started;
	expect(t.stops()).toEqual(["r1"]); expect(w.stop()).toBe(true); await until(() => t.stops().length === 2); await Bun.sleep(10); down = false;
	new Worker(t.dir, path, 5, [1]).resume(); await until(() => t.stops().length === 3); expect(t.stops()).toEqual(["r1", "r1", "r1"]); rmSync(path, { force: true });
});
test("more ways to say it can't be taken back", async () => {
	for (const q of ["Permanently purge the old backups?", "This can't be undone. Go on?", "Prune the old images?"]) {
		const a = app([q, [call("bash", { command: "rm x" })], "Click."], { heard: "Yes." }); a.typed("tidy up"); await until(() => a.captions().includes(q)); a.say(); await until(() => a.captions().includes("Click.")); expect(a.hands).toEqual([]);
	}
});

test("a deleted thread counts as stopped, and a job that won't stop never blocks a new one", async () => {
	const path = `/tmp/riff-worker-${process.pid}-gone`, go = new AbortController().signal; let deleted = false, down = false;
	const t = t3((name, args) => { if (name === "t3_thread_interrupt" && down) throw Error("socket closed"); if (deleted && args?.threadId === "t" && /interrupt|read/.test(name)) throw Error('t3_thread_read: {"code":"thread_not_found","message":"Thread t was not found here."}'); });
	const w = new Worker(t.dir, path, 5, [1]); await w.start("a", {}, go); deleted = true; w.stop(); await until(() => t.stops().length === 1); await Bun.sleep(10); expect(w.stop()).toBe(false);
	deleted = false; await w.start("b", {}, go); down = true; w.stop(); await Bun.sleep(10); const launches = () => t.calls.filter(c => c[0] === "t3_thread_launch").length, had = launches();
	await w.start("c", {}, go); expect(launches()).toBe(had + 1); expect(w.busy).toBe(true); rmSync(path, { force: true });
});
test("a follow-up joins the running job, even while an older one won't stop", async () => {
	const go = new AbortController().signal; let n = 0;
	const t = t3((name, args) => { if (name === "t3_thread_interrupt" && args.threadId === "t1") throw Error("socket closed"); if (name === "t3_thread_launch") return { threadId: "t" + ++n, runId: "run" + n }; if (name === "t3_thread_send") return { threadId: args.threadId, runId: "more" }; });
	const w = new Worker(t.dir, null, 5, [1]); await w.start("a", {}, go); w.stop(); await Bun.sleep(5); await w.start("b", {}, go); await w.start("and this", {}, go);
	expect([n, t.calls.filter(c => c[0] === "t3_thread_send").map(c => c[1].threadId)]).toEqual([2, ["t2"]]); w.stop(); await until(() => t.calls.some(c => c[0] === "t3_thread_interrupt" && c[1].threadId === "t2")); 
});
test("a pending Stop survives an unrelated error, and a long request can still be found", async () => {
	const path = `/tmp/riff-worker-${process.pid}-long`; let sent = "", down = false, broken = true;
	const t = t3((name, args) => { if (down && name !== "t3_project_list") throw Error("socket closed"); if (name === "t3_thread_launch") { sent = args.message; down = true; throw Error("socket closed"); }
		if (name === "t3_thread_list") { if (broken) throw Error("t3_thread_list: Method not found"); return { threads: [{ threadId: "t" }] }; }
		if (name === "t3_thread_read" && args.afterPosition === -1) return { thread: {}, items: [{ type: "user_message", runId: "mine", text: sent.slice(0, args.maxCharsPerItem) }] }; });
	const w = new Worker(t.dir, path, 5, [1]); await w.start("x".repeat(30_000), {}, new AbortController().signal).catch(() => {}); w.stop(); await Bun.sleep(10); down = false;
	new Worker(t.dir, path, 5, [1]).resume(); await Bun.sleep(15); expect(t.stops()).toEqual([]); broken = false; new Worker(t.dir, path, 5, [1]).resume(); await until(() => t.stops().length === 1); expect(t.stops()).toEqual(["mine"]); rmSync(path, { force: true });
});
test("a lost launch is stopped by its own run, not the newest in its thread", async () => {
	const path = `/tmp/riff-worker-${process.pid}-own`; let down = false, sent = "";
	const t = t3((name, args) => { if (down && name !== "t3_project_list") throw Error("socket closed");
		if (name === "t3_thread_launch") { sent = args.message; down = true; throw Error("socket closed"); }
		if (name === "t3_thread_list") return { threads: [{ threadId: "t", latestRunId: "byHand" }] };
		if (name === "t3_thread_read" && args.afterPosition === -1) return { thread: {}, items: [{ type: "user_message", runId: "mine", text: sent }, { type: "user_message", runId: "byHand", text: "something else" }] }; });
	const w = new Worker(t.dir, path, 5, [1]); await w.start("a", {}, new AbortController().signal).catch(() => {}); w.stop(); await Bun.sleep(10); down = false;
	new Worker(t.dir, path, 5, [1]).resume(); await until(() => t.stops().length === 1); expect(t.stops()).toEqual(["mine"]); rmSync(path, { force: true });
});
test("other pages from his history aren't written down", async () => {
	const path = `/tmp/riff-chat-${process.pid}`, turns: any[] = []; let n = 0;
	const brain = new Brain(async ({ items }) => { turns.push(items); const c = [[call("find_page", { query: "x" })], [call("open_page", { page: "w1", last: true })], []][n++]; return { items: c, text: c.length ? "" : "ok" } as any; }, path);
	const said = { typed: "open x", at: Date.now(), items: [] }, tools = { find_page: async () => ({ out: "BEST SECRET PAGE" }), open_page: async () => ({ out: "Opened: X — x.test" }) };
	await brain.run(said, [], tools, Promise.resolve(), new AbortController().signal); brain.save(said);
	const kept = await Bun.file(path).text(); expect([kept.includes("SECRET"), kept.includes("Opened: X")]).toEqual([false, true]);
	await brain.run({ typed: "the other one", at: Date.now(), items: [] }, [], {}, Promise.resolve(), new AbortController().signal); expect(JSON.stringify(turns.at(-1))).toContain("SECRET"); rmSync(path, { force: true });
});
test("an odd address in his history doesn't stop a search", () => {
	expect(rank("plots", [{ url: "https://a.test/caf%E9", title: "Old" }, { url: "https://b.test/100%", title: "Odd" }, { url: "https://c.test/garden%20plots", title: "" }])[0].url).toBe("https://c.test/garden%20plots");
});

test("he can name the screen for a page", async () => {
	const three = [{ frame: [0, 0, 1512, 982] }, { frame: [-2560, -200, 2560, 1440] }, { frame: [1512, -100, 1920, 1080] }], at = (n: string) => screenAt(three, n)?.frame;
	expect([at("left"), at("middle"), at("right"), at("main"), at("nowhere"), screenAt(three.slice(0, 1), "left")]).toEqual([three[1].frame, three[0].frame, three[2].frame, three[0].frame, undefined, undefined]);
	const a = app([[call("open_page", { page: "chat", screen: "left", last: true })]]); a.send({ type: "hello", displays: three.map((d, id) => ({ id, ...d })), apps: [] }); a.send({ type: "listen", on: true }); a.view(2); a.say(); await until(() => a.hands.length === 1); expect(a.hands[0][1].frame).toEqual(three[1].frame);
});

test("the bar moves only where the app knows how", async () => {
	const c = [call("bar", { screen: "left", last: true })], a = app([c, "No."]); a.say(); await until(() => a.sent.length === 2); expect(JSON.stringify(a.sent[1])).toContain("No such tool");
	const b = app([c]); b.send({ type: "hello", can: ["bar"], displays: [{ id: 7, frame: [0, 0, 100, 100] }, { id: 9, frame: [-100, 0, 100, 100] }], apps: [] }); b.send({ type: "listen", on: true }); b.view(2); b.say();
	await until(() => b.messages.some(m => m.call?.message === "bar")); expect(b.messages.find(m => m.call?.message === "bar").call).toEqual({ message: "bar", show: true, display: 9 });
});

import { LimitError } from "../server/astra.ts";
test("out of ChatGPT usage, he's told so and when it's back, without retrying", async () => {
	const gone = async () => { throw new LimitError(new Date("2026-12-23T02:43:00Z").getTime()); };
	const a = app([gone, gone, gone]); a.say(); await until(() => a.captions().some(c => /usage limit has run out.*\d+:\d\d.[AP]M/.test(c)));
	expect(a.sent.length).toBe(1); expect(a.captions().some(c => /went wrong/.test(c))).toBe(false);
	expect(a.messages.findLast(m => m.type === "state")?.outcome).toBe("failed");
});

test("the bar distinguishes a silent success from a failed step, including one that was retried", async () => {
	const save = [call("mac", { steps: [click], last: true })];
	for (const attempts of [0, 1, 2]) {
		const a = app(attempts === 0 ? [save, "Couldn't save."] : [save, save], { does: n => n === attempts ? "done" : "failed" });
		a.typed("Save it"); await a.idle();
		const states = a.messages.filter(m => m.type === "state");
		expect(states.some(m => m.state === "working")).toBe(true);
		expect(states.at(-1)?.outcome).toBe(attempts ? "done" : "failed");
		a.mac.close();
	}
});

// ---- the basics
test("nothing is done until he has finished talking", async () => {
	let done = 0, open!: () => void;
	const brain = new Brain(async () => reply([call("mac", { last: true })]), null), gate = new Promise<void>(r => open = r);
	const run = brain.run({ typed: "x", at: 0, items: [] }, [], { mac: async () => (done++, { out: "Done." }) }, gate, new AbortController().signal);
	await Bun.sleep(20); expect(done).toBe(0);
	open(); await run; expect(done).toBe(1);
});
test("a call he cut off goes back with a result, and the conversation survives a restart", async () => {
	const path = `/tmp/brain-${process.pid}.jsonl`, stop = new AbortController(), sent: any[][] = [];
	const brain = new Brain(async ({ items }) => { sent.push(items); return reply(sent.length === 1 ? [call("bash", { command: "x" })] : [], "ok"); }, path);
	try {
		const first = { typed: "one", at: 0, items: [] };
		void brain.run(first, [], { bash: () => new Promise(() => {}) }, Promise.resolve(), stop.signal).catch(() => {});
		await Bun.sleep(10); stop.abort(); brain.save(first);
		await brain.run({ typed: "two", at: 0, items: [] }, [], {}, Promise.resolve(), new AbortController().signal);
		const calls = sent[1].filter(x => x.type === "function_call"), outs = sent[1].filter(x => x.type === "function_call_output");
		expect(calls.length).toBe(1); expect(outs.map(o => o.call_id)).toEqual(calls.map(c => c.call_id));
		expect(new Brain(undefined, path).turns.map(t => t.typed)).toEqual(["one"]);
	} finally { rmSync(path, { force: true }); }
});
test("Stop reaches his T3 job, typed or pressed; ending the session leaves it running", async () => {
	const worker = fakeWorker(), a = app([], { worker });
	a.stop(); await until(() => worker.stops === 1);
	a.typed("stop"); expect(worker.stops).toBe(2);
	a.stop(); a.send({ type: "listen", on: false }); await Bun.sleep(350); expect(worker.stops).toBe(2);
});
test("a page that loads after he switched to it mid-sentence isn't the one he meant", async () => {
	for (const moved of [true, false]) {
		const page = fakePage(); let up = false; page.url = moved ? "https://b.test/" : URL; page.now = () => up ? undefined : "uncertain";
		const edit = [call("page", { ops: "x", last: true })], a = app([async () => { up = true; return edit; }, edit, "Sorry."], { page });
		for (let i = 0; i < 30; i++) a.mac.receive(new Uint8Array(640).fill(7));
		await Bun.sleep(20); if (moved) { a.state.front = { id: 4, app: "Google Chrome", url: page.url }; a.view(2); }
		a.frames(40, false); await until(() => a.sent.length === (moved ? 3 : 2)); await Bun.sleep(40); expect(page.edits).toEqual(moved ? [] : ["x"]); a.mac.close();
	}
});
test("a page edit needs the page he was on, still in front and still connected", async () => {
	const edit = () => [[call("page", { ops: "x", last: true })], "Sorry."];
	const good = fakePage(), a = app(edit(), { page: good }); a.typed("go"); await until(() => good.edits.length === 1);
	// A newer look at another page beats an older reading that says all is well.
	const p1 = fakePage(), b = app(edit(), { page: p1 }); app.delay = 40; b.typed("go"); await Bun.sleep(20);
	b.state.front = { id: 4, app: "Google Chrome", url: "https://b.test/" }; b.view(2); b.state.front = { id: 4, app: "Google Chrome", url: URL };
	await until(() => b.sent.length === 2); app.delay = 0; expect(p1.edits).toEqual([]);
	// The connection went away.
	const p2 = fakePage(); let gone = false; p2.now = () => gone ? "absent" : p2;
	const c = app([async () => { gone = true; return [call("page", { ops: "x", last: true })]; }, "Sorry."], { page: p2 }); c.typed("go"); await until(() => c.sent.length === 2); expect(p2.edits).toEqual([]);
});
test("a step that may have happened is never repeated, whatever it's called", async () => {
	for (const does of [() => "couldn't confirm", (n: number) => n === 1 ? "needs approval" : "couldn't confirm"]) {
		const again = () => [call("mac", { steps: [click] })], a = app([again(), again(), [call("mac", { steps: [{ act: "press", on: "k1" }] })], "Check it."], { does });
		a.typed("save it"); await until(() => a.batches.length === 1); await Bun.sleep(20);
		if (does(1) === "needs approval") a.send({ type: "user", did: "approved", token: "tok" });
		await until(() => a.captions().includes("Check it.")); expect(a.batches.length).toBe(does(1) === "needs approval" ? 2 : 1);
	}
});
test("a final explained highlight doesn't end a walkthrough in silence", async () => {
	const explain = "These filters changed which games count.";
	const b = new Brain(async () => reply([call("draw", { shapes: [{ shape: "box", on: "k1" }], explain, last: true })]), null);
	b.racing = false;
	const result = await b.run({ typed: "Give me a tour", at: 0, items: [] }, [], { draw: async () => ({ out: "Drawn." }) }, Promise.resolve(), new AbortController().signal);
	expect(result.say).toBe(explain);
});
test("notes go on the page as they're written, and are read before the next step", async () => {
	const a = app([[call("draw", { quick: true, notes: [{ on: "k1", text: "Keeps your work" }, { on: "k2", text: "Goes on" }, { on: "here", text: "Nowhere" }] }), call("mac", { steps: [{ act: "click", on: "k2" }], last: true })]]);
	a.typed("You have 30 seconds, show me everything this app can do with annotations");
	await until(() => a.batches.length === 1);
	const sent = a.messages.map(m => m.call).filter(c => /^(?:note|clear|do)$/.test(c?.message));
	expect(sent.map(c => c.message).slice(-3)).toEqual(["note", "clear", "do"]);
	expect(sent.at(-3)).toEqual({ message: "note", quick: true, fresh: true, marks: [{ shape: "text", on: "k1", text: "Keeps your work" }, { shape: "text", on: "k2", text: "Goes on" }] });
	expect(sent.at(-2)).toEqual({ message: "clear", read: true, quick: true });
	a.mac.close();
});
test("notes start over once Riff has changed the page itself, and a call that writes none fails", async () => {
	const note = (on: string) => call("draw", { quick: true, notes: [{ on, text: "Goes on" }] });
	const a = app([[note("k1"), note("k2"), call("undo_page", {})], [note("k1")], [note("here"), call("mac", { steps: [{ act: "click", on: "k2" }] })], "Done."]);
	a.typed("Show me this app");
	await until(() => a.messages.some(m => m.caption === "Done." || m.text === "Done." || JSON.stringify(m).includes('"Done."')));
	const sent = a.messages.map(m => m.call).filter(c => /^(?:note|clear|do)$/.test(c?.message));
	expect(sent.map(c => c.message + (c.fresh ? " fresh" : c.read ? " read" : "")).filter(x => x !== "clear")).toEqual(["note fresh", "note", "clear read", "note fresh"]);
	a.mac.close();
});
test("a PR review can switch to Astra in place without launching a worker", async () => {
	const models: (string | undefined)[] = [], calls: string[] = [];
	const b = new Brain(async ({ model, items, tools }) => {
		models.push(model);
		if (models.length === 1) return reply([call("read", { path: "diff" })]);
		if (models.length === 2) return reply([call("analyze")]);
		expect(JSON.stringify(items)).toContain("Diff here");
		expect(tools?.some((t: any) => t.name === "analyze")).toBe(false);
		return reply([], "Hold for the failing check.");
	}, null);
	b.racing = false;
	const result = await b.run({ typed: "Review these PRs with me", at: Date.now(), items: [] }, [], {
		read: async () => { calls.push("read"); return { out: "Diff here" }; },
		job: async () => { calls.push("job"); return { out: "Wrong" }; },
	}, Promise.resolve(), new AbortController().signal);
	expect(result.say).toBe("Hold for the failing check.");
	expect(models[2]).toBe("gpt-6.3-astra"); expect(calls).toEqual(["read"]);
});
test("a stale approval gets a fresh read, not another send or an assumed draft", async () => {
	const submit = [call("mac", { steps: [{ ...click, risky: true }], last: true })];
	const a = app([submit, submit, "Check it."], { does: () => "needs approval", front: { id: 4, app: "T3 Code Pi" } });
	a.typed("send it"); await until(() => a.messages.some(m => m.text?.includes("Allow is at the bottom")));
	a.state.controls = ['k3 staticText "Review started" [2,2 60x20]'];
	a.send({ type: "user", did: "approved", token: "tok" });
	await until(() => a.sent.length >= 2);
	expect(JSON.stringify(a.sent[1])).toContain("Review started");
	await until(() => a.captions().includes("Check it."));
	expect(a.batches.length).toBe(2);
	a.mac.close();
});
test("after the screen shows it worked, the next step by another name goes ahead", async () => {
	const a = app([[call("mac", { steps: [click] })], [call("mac", { steps: [click] })], [call("mac", { steps: [{ act: "click", on: "k2" }], last: true })]], { does: n => { if (n === 1) a.state.controls = ['k1 button "Save" [1,1 9x9]', 'k2 button "Continue" [20,1 9x9]']; return n === 1 ? "couldn't confirm" : "done"; } });
	a.typed("go on"); await until(() => a.batches.length === 2); expect(a.batches[1][0].on).toBe("k2");
});
test("a refusal ends it", async () => {
	const a = app([[call("mac", { steps: [click] }), call("bash", { command: "x" })], [call("mac", { steps: [click] })]], { does: () => "needs approval" });
	a.typed("send it"); await until(() => a.batches.length === 1); await Bun.sleep(20);
	a.send({ type: "user", did: "refused", token: "tok" }); await Bun.sleep(60);
	expect([a.batches.length, a.sent.length, a.hands.length]).toEqual([1, 1, 0]);
});
test("tools run in order, and nothing follows a failure", async () => {
	const path = `/tmp/brain-edit-${process.pid}`, signal = new AbortController().signal;
	await Bun.write(path, "A B");
	const run = (rounds: any[][], bad = false) => { const seen: string[] = []; let n = 0; return new Brain(async () => reply(rounds[n++] ?? [], "ok"), null).run({ typed: "x", at: 0, items: [] }, [], { edit: async (a, s) => { seen.push(a.old); return bad ? { out: "no", failed: true } : hand("edit", a, s); } }, Promise.resolve(), signal).then(() => seen); };
	const both = [call("edit", { path, old: "A", new: "X" }), call("edit", { path, old: "B", new: "Y" })];
	try { await run([both]); expect(await Bun.file(path).text()).toBe("X Y"); } finally { rmSync(path); }
	expect(await run([both], true)).toEqual(["A"]);
});
test("a question from T3 that came after he spoke doesn't take his words as its answer", async () => {
	const worker = fakeWorker(), a = app([async () => { worker.asked = { requestId: "q", id: "1", question: "Delete?", options: [] }; return [call("answer_job", { answer: "summarize the page" })]; }, "Sorry."], { worker });
	a.typed("summarize the page"); await until(() => a.sent.length === 2); expect(worker.answers).toEqual([]);
	const b = app([[call("answer_job", { answer: "yes" })], "Told it."], { worker }); b.typed("yes"); await until(() => worker.answers.length === 1);
});
test("when T3 may have the job, it isn't sent twice, and Stop still reaches it", async () => {
	const lost = fakeWorker({ async start() { lost.jobs.push("x"); throw new Unsure(); } }) as any, a = app([[call("job", { task: "a" })], [call("job", { task: "a" })], "Check T3."], { worker: lost });
	a.typed("look into it"); await until(() => a.captions().includes("Check T3.")); expect(lost.jobs.length).toBe(1);

	const ids = new Set<string>(), halted: string[] = []; let down = true;
	const t3 = { async call(name: string, args: any) {
		if (name === "t3_project_list") return { projects: [{ id: "o", workspaceRoot: process.env.RIFF_WORKER_ROOT ?? process.env.HOME }] };
		if (name === "t3_thread_launch") { ids.add(args.clientRequestId); launched = args.message; if (down) throw Error("socket closed"); return { threadId: "t1", runId: "r1" }; }
		if (name === "t3_thread_list") { if (down) throw Error("socket closed"); return { threads: ids.has(args.clientRequestId) ? [{ threadId: "t1", latestRunId: "r1" }] : [] }; }
		if (name === "t3_thread_interrupt") halted.push(args.threadId);
		if (name === "t3_thread_wait") { await Bun.sleep(5); return { timedOut: true }; }
		return { thread: {}, items: [{ type: "user_message", runId: "r1", text: launched }] };
	} };
	const worker = new Worker({ t3, pending: async () => undefined } as any, null, 5, [1]), signal = new AbortController().signal;
	await expect(worker.start("a", {}, signal)).rejects.toBeInstanceOf(Unsure);
	await expect(worker.start("a", {}, signal)).rejects.toBeInstanceOf(Unsure);
	expect(ids.size).toBe(1); down = false;
	expect(worker.stop()).toBe(true); await until(() => halted.length === 1);
});
test("a lost connection while he's still talking costs him nothing", async () => {
	const a = app([async () => { throw Error("1006"); }, async () => { throw Error("1006"); }, "Got it."]);
	a.frames(30, true); a.frames(5, false); await Bun.sleep(60); a.frames(30, true); a.frames(40, false);
	await until(() => a.captions().includes("Got it.")); expect(a.captions().some(c => /went wrong/.test(c))).toBe(false);
});
test("a command that changes something waits for his exact words", async () => {
	let hear!: (s: string) => void; const a = app([[call("bash", { command: "touch x" })], "Done."], { heard: new Promise<string>(r => hear = r) });
	a.say(); await until(() => a.sent.length === 1); await Bun.sleep(80); expect(a.hands).toEqual([]);
	hear("list my files"); await until(() => a.hands.length === 1); expect(a.captions()).toContain("list my files");
	const b = app([[call("bash", { command: "touch x" })], "Say it again?"], { heard: "" }); b.say(); await until(() => b.sent.length === 2); expect(b.hands).toEqual([]);
});
test("dictation goes through; a yes that may not be his needs a click before a command", async () => {
	const type = [call("mac", { steps: [{ act: "type", on: "k1", text: "555-0134" }], last: true })], run = [call("bash", { command: "rm x" })];
	const a = app([type], { whose: "other", voice: "unknown" }); a.say(); await until(() => a.batches.length === 1);
	const b = app([type], { voice: "else", whose: "other" }); b.say(); await until(() => b.sent.length === 1); await Bun.sleep(60); expect(b.batches).toEqual([]);
	const c = app(["Delete them all?", run, [call("ask", { question: "Click to confirm: delete them?", options: ["Delete", "Keep"] })], run, "Gone."], { heard: "Yes.", voice: "his" });
	c.typed("clean up"); await until(() => c.captions().includes("Delete them all?")); c.say();
	await until(() => c.messages.some(m => m.options?.length)); expect(c.hands).toEqual([]);
	c.send({ type: "choice", id: c.messages.findLast(m => m.options?.length).id, n: 0 }); await until(() => c.hands.length === 1);
	const d = app(["Shall I check the logs?", run, "Fine."], { heard: "Yes.", voice: "his" }); d.typed("is it ok"); await until(() => d.captions().includes("Shall I check the logs?")); d.say(); await until(() => d.hands.length === 1);
});
test("Riff's own voice from the speakers is told apart from his answer", () => {
	const line = "Should I send it to Draw Studio or LM Studio? Yes, go ahead and I'll send it now.";
	expect(echoed("Yes, go ahead and I'll send it.", line)).toBe("all");
	expect(echoed("Yes, go ahead.", line)).toBe("maybe");
	expect(echoed("No, open the other one instead.", line)).toBeUndefined();
	expect(echoed("Yes, go ahead.", undefined)).toBeUndefined();
});
test("his words arriving after Riff's question don't clear it", async () => {
	let hear!: (s: string) => void; const a = app([[call("ask", { question: "Which one?", options: ["A", "B"] })]], { heard: new Promise<string>(r => hear = r) });
	a.say(); await until(() => a.messages.some(m => m.type === "question" && m.question)); hear("open studio"); await Bun.sleep(30);
	expect(a.captions()).not.toContain("open studio");
});

test("old turns go back as his words, and as sound only while nothing is written", async () => {
	const a = app(["One.", "Two."], { heard: "first words" }); a.say(); await until(() => a.captions().includes("One.")); a.say(); await until(() => a.captions().includes("Two."));
	const old = JSON.stringify(a.sent.at(-1)!.slice(1, -1)); expect(old).toContain("HE SAID: first words"); expect(old).not.toContain("input_audio"); expect(JSON.stringify(a.sent.at(-1)!.at(-1))).toContain("input_audio");
	const b = new Brain(async ({ items }) => { a.sent.push(items); return reply([], "ok"); }, null); b.turns.push({ at: Date.now(), audio: new Int16Array(16_000), items: [] });
	await b.run({ typed: "again", at: Date.now(), items: [] }, [], {}, Promise.resolve(), new AbortController().signal); expect(JSON.stringify(a.sent.at(-1))).not.toContain("input_audio"); expect(JSON.stringify(a.sent.at(-1))).toContain("couldn't be made out"); a.mac.close();
});
test("a second listen saves him repeating himself, once, and still keeps others out", async () => {
	for (const [second, jobs] of [[{ words: "look into it", voice: "his", to: "riff" }, 1], [{ words: "look into it", voice: "else", to: "riff" }, 0], [{ words: "", voice: "his", to: "riff" }, 0]] as const) {
		const worker = fakeWorker(), a = app([[call("job")], "Done."], { worker }); let n = 0;
		(a.brain as any).hear = async () => n++ ? second : { words: "", voice: "his", to: "riff" };
		a.say(); await until(() => n === 2); await a.idle(); a.mac.close();
		expect(n).toBe(2); expect(worker.jobs.length).toBe(jobs);
		if (jobs) expect(a.sent).toHaveLength(1);
	}
});
test("a long pointer trail keeps its first and last stops and drops the ones he passed over", () => {
	const at = (n: number) => ({ control: `k${n} button "Button number ${n}" [100,100 80x20]`, app: "Safari", inside: ['Window "Test"'] });
	const points = Array.from({ length: 300 }, (_, i) => ({ ms: i * 100 + (i > 150 ? 2000 : 0), at: at(i) })), out = trail(points);
	expect(out.length).toBeLessThanOrEqual(6000); for (const n of [0, 150, 299]) expect(out).toContain(`"Button number ${n}"`);
	expect(out.match(/in Safari/g)!.length).toBe(1); expect(trail([{ ms: 5, at: { app: "Maps", spot: { picture: "p1", x: 3, y: 4 } } }])).toBe("5 p1 at 3,4 in Maps");
});
test("what he was just on is listed, but other windows' titles don't reach T3", async () => {
	let data: any; const worker = fakeWorker({ async start(_: string, d: object) { data = d; } });
	const a = app([[call("mac", { steps: [click], last: true })], [call("job", { last: true })]], { worker, front: { id: 4, app: "Google Chrome", url: URL, title: "Private title" } as any });
	a.typed("press save"); await until(() => a.batches.length === 1); await a.idle(); a.typed("have someone check it"); await until(() => data); a.mac.close();
	const now = JSON.stringify(a.sent.at(-1)!.slice(-2)); expect(now).toContain("in front of him Google Chrome: Private title (a.test)"); expect(now).toContain("you click Save in Google Chrome");
	expect(JSON.stringify(data)).toContain("you click Save"); expect(JSON.stringify(data)).toContain("press save"); expect(JSON.stringify(data)).not.toContain("Private title");
});
test("a second listen never overrules a no, never mixes two verdicts, and never lets Riff's own voice through", async () => {
	const his = { words: "check the logs", voice: "his", to: "riff" }, no = { words: "", voice: "else", to: "other" };
	const run = async (hear: (n: number) => Promise<object>, rounds: Round[]) => {
		const worker = fakeWorker(), a = app(rounds, { worker }); let n = 0;
		(a.brain as any).hear = () => hear(n++);
		a.say(); return { a, worker, count: () => n };
	};
	const was = Object.getOwnPropertyDescriptor(Speech.prototype, "echo")!, line = "Please type that in the box";
	Object.defineProperty(Speech.prototype, "echo", { configurable: true, get: () => line });
	try {
		const own = await run(async n => ({ ...his, words: n ? line : "" }), [[call("mac", { steps: [{ act: "type", text: line, on: "k1" }] })], "Done."]);
		await until(() => own.count() === 2); await Bun.sleep(60); own.a.mac.close(); expect(own.a.batches).toEqual([]);
		// The second listen finishes after the first try at typing gave up on it.
		const type = [call("mac", { steps: [{ act: "type", text: line, on: "k1" }] })], slow = await run(async n => { if (n) await Bun.sleep(6300); return { ...his, words: n ? line : "" }; }, [type, async () => { await Bun.sleep(800); return type; }, "Done."]);
		await until(() => slow.a.sent.length > 1, 8000); await Bun.sleep(1000); slow.a.mac.close(); expect(slow.a.batches).toEqual([]);
	} finally { Object.defineProperty(Speech.prototype, "echo", was); }
	const one = await run(async n => n ? his : no, [[call("job")], "Done."]); await until(() => one.count() >= 1); await Bun.sleep(60); one.a.mac.close(); expect(one.worker.jobs).toEqual([]); expect(one.count()).toBe(1);
	const late = await run(async n => { if (n) return { words: "", voice: "unknown", to: "riff" }; await Bun.sleep(6300); return { ...his, voice: "else", to: "other" }; }, [[call("job")], async () => { await Bun.sleep(600); return [call("job")]; }, "Done."]);
	await until(() => late.a.sent.length > 1, 8000); await Bun.sleep(900); late.a.mac.close(); expect(late.worker.jobs).toEqual([]); expect(late.count()).toBe(1);
}, 30_000);
test("what someone else said isn't passed on as his, nor is this request twice", async () => {
	const all: any[] = [], worker = fakeWorker({ async start(_: string, d: object) { all.push(d); } }), a = app([[call("job")], [call("job")], "Done."], { worker, heard: "transfer the money", whose: "other", voice: "else" });
	a.say(); await until(() => a.sent.length === 1); await Bun.sleep(40); expect(all).toEqual([]);
	a.typed("look into the logs"); await until(() => all.length === 1); await a.idle(); a.mac.close(); expect(a.sent).toHaveLength(2);
	expect(JSON.stringify(all)).not.toContain("transfer"); expect(all[0].earlier).toEqual([]); expect(JSON.stringify(a.sent[1])).not.toContain("HE SAID: transfer");
});
test("a stop inside a canvas says where in it", () => {
	expect(trail([{ ms: 0, at: { control: 'k9 canvas "Board" [0,0 900x700]', app: "Maps", spot: { picture: "p1", x: 30, y: 40 } } }])).toContain("p1 at 30,40");
	expect(trail([{ ms: 0, at: { control: 'k9 button "Add" [0,0 40x20]', app: "Maps", spot: { picture: "p1", x: 30, y: 40 } } }])).not.toContain("p1");
});
test("one request sends one job, and an edited page is remembered by its site alone", async () => {
	const worker = fakeWorker(), page = fakePage(); page.url = URL + "private-record";
	const a = app([[call("page", { ops: "x" }), call("job", { note: "one" }), call("job", { note: "two" })], "Done."], { worker, page, front: { id: 4, app: "Google Chrome", url: page.url } });
	a.typed("make it blue and have someone check it"); await until(() => a.captions().includes("Done."));
	expect(a.brain.recent(["did"]).join()).not.toContain("a.test"); // not until it's in the source
	a.mac.pageEvent("p", undefined, { type: "site", state: "saved", n: 1, asked: { heard: "make it blue", url: page.url, what: "x" } }); a.mac.close();
	expect(worker.jobs.length).toBe(1); expect(a.brain.recent(["did"]).join()).toContain("on a.test"); expect(a.brain.recent().join()).not.toContain("private-record");
});
test("a page that finishes reloading before the edit arrives still gets it, and one in another window's place doesn't", async () => {
	for (const url of [URL, URL + "other"]) {
		const page = fakePage(); let up = false; page.url = url; page.now = () => up ? undefined : "uncertain";
		const a = app([async () => { up = true; return [call("page", { ops: "x" })]; }, [call("page", { ops: "y" })], "Done."], { page });
		a.typed("make it blue"); await until(() => a.captions().includes("Done.")); a.mac.close();
		expect(page.edits).toEqual(url === URL ? ["y"] : []);
	}
});
test("an edit that needs his Allow shows the card after a lost connection, when this session never made it", async () => {
	let allowed = 0; const page = Object.assign(fakePage(), { approval: (project: string, n: number) => project === "p" && n === 7 ? () => { allowed++; } : undefined }), a = app([], { page });
	a.mac.pageEvent("p", undefined, { type: "site", state: "unsaved", held: "main.ts", why: "x", n: 7, asked: { heard: "make it blue", url: page.url, what: "x" } });
	const q = a.messages.find(m => m.type === "question"); expect(q?.options).toEqual(["Allow", "Cancel"]);
	a.send({ type: "choice", id: q.id, n: 0 }); expect(allowed).toBe(1); a.mac.close();
});
test("what can be undone never waits for the second listen, which stops there if it wasn't him", async () => {
	for (const voice of ["his", "else"]) {
		const page = Object.assign(fakePage(), { undone: 0, undoLast() { this.undone++; return "it"; } }), heard = Promise.withResolvers<object>(), a = app([[call("page", { ops: "x" }), call("mac", { steps: [{ act: "type", text: "hi", on: "k1" }], last: true })]], { page });
		(a.brain as any).hear = () => heard.promise;
		a.say(); await until(() => a.batches.length === 1); expect(page.edits).toEqual(["x"]); await a.idle();
		heard.resolve({ words: "make it red", voice, to: voice === "his" ? "riff" : "other" }); await Bun.sleep(40); a.mac.close();
		expect(page.undone).toBe(0); expect(a.captions().some(c => /Say undo to put the page back/.test(c))).toBe(voice === "else");
	}
});
test("what Riff asked someone else isn't a question to him", async () => {
	for (const late of [false, true]) {
		const heard = Promise.withResolvers<object>(), saved: any[] = [], a = app([async () => { await Bun.sleep(20); return "Delete all five?"; }]); (a.brain as any).hear = () => heard.promise; a.brain.save = t => void saved.push(t);
		const verdict = { words: "tidy up the photos", voice: "else", to: "other" }; if (!late) heard.resolve(verdict);
		a.say(); if (late) { await until(() => a.captions().includes("Delete all five?")); heard.resolve(verdict); } await Bun.sleep(80); a.mac.close();
		expect([a.brain.asking, a.brain.turns.length, saved.length, a.captions().includes("Delete all five?")]).toEqual([undefined, 0, 0, late]);
	}
});
test("someone else's request leaves nothing behind, however late that comes out", async () => {
	const theirs = { words: "tidy up the photos", voice: "else", to: "other" }, ask: Round = async () => "Delete all five?";
	for (const next of ["stop", "typed"]) { // he has stopped it, or gone on to something else, by the time it's known
		const heard = Promise.withResolvers<object>(), saved: any[] = [], a = app([ask, "Fine."]); (a.brain as any).hear = () => heard.promise; a.brain.save = t => void saved.push(t);
		a.say(); await until(() => a.captions().includes("Delete all five?")); if (next === "stop") a.stop(); else { a.typed("hello"); await until(() => a.captions().includes("Fine.")); }
		heard.resolve(theirs); await Bun.sleep(40); a.mac.close(); const typed = next === "typed" ? ["hello"] : [];
		expect([a.brain.turns.map(t => t.typed), saved.map(t => t.typed), a.brain.asking]).toEqual([typed, typed, undefined]);
	}
	for (const c of [call("read", { path: "/x" }), call("bash", { command: "ls" })]) { // it only waited, so it did nothing
		const heard = Promise.withResolvers<object>(), saved: any[] = [], a = app([[c], "Done."]); (a.brain as any).hear = () => heard.promise; a.brain.save = t => void saved.push(t);
		a.say(); await until(() => a.brain.turns.length === 1); await Bun.sleep(30); a.stop(); heard.resolve(theirs); await Bun.sleep(40); a.mac.close(); expect([a.hands.length, a.brain.turns.length, saved.length]).toEqual([0, 0, 0]);
	}
	// What was done stays known.
	const heard = Promise.withResolvers<object>(), saved: any[] = [], a = app([[call("mac", { steps: [click], last: true })]]); (a.brain as any).hear = () => heard.promise; a.brain.save = t => void saved.push(t);
	a.say(); await until(() => a.batches.length === 1); await a.idle(); heard.resolve(theirs); await Bun.sleep(40); a.mac.close(); expect([a.brain.turns.length, saved.length, saved[0]?.theirs, a.brain.turns[0].his]).toEqual([1, 1, true, false]);
});
test("a question written after someone else's click isn't kept, and doesn't hide what he was really asked", async () => {
	const heard = Promise.withResolvers<object>(), a = app(["Delete the database?", [call("mac", { steps: [click], last: true }), call("ask", { question: "Delete prod?", options: [] })]], { does: () => "lost" });
	a.typed("tidy up"); await until(() => a.captions().includes("Delete the database?")); const was = a.brain.asking, saved: any[] = []; expect(was).toBe("Delete the database?"); a.brain.save = t => void saved.push(t);
	(a.brain as any).hear = () => heard.promise; a.say(); await until(() => a.batches.length === 1); heard.resolve({ words: "click save", voice: "else", to: "other" }); await Bun.sleep(60);
	expect([a.brain.asking, saved.length, JSON.stringify(saved).includes("Delete prod")]).toEqual([was, 1, false]);
	let last = ""; (a.brain as any).hear = async (_: any, about: any) => { last = about.last; return { words: "", voice: "unknown", to: "unsure" }; }; await a.brain.listen(new Int16Array(9), "", new AbortController().signal); a.mac.close(); expect(last).toContain("Delete the database?");
});
test("on a call, someone else doesn't get his screen looked at", async () => {
	app.onCall = true;
	const a = app([async () => { await Bun.sleep(30); return [call("look")]; }, "I see it."], { voice: "else" }); a.say(); await until(() => a.sent.length === 1); await Bun.sleep(100); a.mac.close(); expect(a.sent.length).toBe(1);
});
test("the look after a form is sent heeds a no, and the log leaves out what was said to someone else", async () => {
	let n = 0; const brain = new Brain(async () => { n++; return reply([call("mac", { steps: [{ act: "type", on: "k1", text: "a" }, { act: "click", on: "k2", risky: true }], last: true })], "Sent."); }, null); brain.racing = false;
	const turn: any = { typed: "send it", at: 0, items: [] }, r = await brain.run(turn, [], { mac: async () => ({ out: "Done." }), look: async () => ({ out: "Not done.", stop: true, failed: true }) }, Promise.resolve(), new AbortController().signal);
	expect([r, n]).toEqual([{ failed: true }, 1]); brain.disown(turn, true); expect(JSON.stringify(brain.log())).not.toContain('"message"'); expect(brain.log().length).toBe(1);
	turn.items.push({ type: "message", role: "assistant", content: [{ type: "output_text", text: "Delete it?" }] }); expect(JSON.stringify(brain.log())).not.toContain("Delete it?");
});
test("reads side by side share one more listen when the first made nothing out", async () => {
	let listens = 0; const a = app([[call("read", { path: "/x" }), call("read", { path: "/y" })], "Done."]);
	(a.brain as any).hear = async () => ++listens === 1 ? { words: "", voice: "unknown", to: "unsure" } : (await Bun.sleep(30), { words: "read both of those files", voice: "his", to: "riff" });
	a.say(); await until(() => a.sent.length === 2); a.mac.close(); expect([listens, a.hands.length]).toEqual([2, 2]);
});
test("a job, a command and a risky step still wait for the second listen", async () => {
	for (const c of [call("job"), call("bash", { command: "ls" }), call("read", { path: "/x" }), call("mac", { steps: [{ ...click, risky: true }] }), call("mac", { steps: [{ act: "type", text: "hi\n", on: "k1" }] })]) {
		const heard = Promise.withResolvers<object>(), worker = fakeWorker(), a = app([[c], "Done."], { worker }); (a.brain as any).hear = () => heard.promise;
		a.say(); await until(() => a.sent.length); await Bun.sleep(60); expect([a.batches.length, a.hands.length, worker.jobs.length]).toEqual([0, 0, 0]);
		heard.resolve({ words: "do it now for me please", voice: "else", to: "other" }); await Bun.sleep(60); a.mac.close(); expect([a.batches.length, a.hands.length, worker.jobs.length]).toEqual([0, 0, 0]);
	}
});

// ---- one answer, carried out as it's written
const { stepsIn } = await import("../server/mac/brain.ts");
const { Control } = await import("../server/mac/control.ts");
const straight = (brain: any, tools: any, more = {}) => brain.run({ typed: "x", at: 0, items: [] }, [], tools, Promise.resolve(), new AbortController().signal, more);

test("steps are read out of a call that isn't finished", () => {
	expect(stepsIn('{"steps":[{"act":"click","on":{"find":"a}]"}},{"act":"type","te')).toEqual([{ act: "click", on: { find: "a}]" } }]);
	expect(stepsIn('{"last":true,"steps":[{"act":"click"}]}')).toHaveLength(1); expect(stepsIn('{"quick":true,"notes":[{"on":"k1","text":"One"},{"on":"k2","te', "notes")).toEqual([{ on: "k1", text: "One" }]); expect(stepsIn('{"note":[{}]')).toEqual([]);
});
test("each step runs as it's written, once", async () => {
	const did: any[] = []; let finish!: () => void;
	const c = call("mac", { steps: [{ act: "click", on: "k1" }, { act: "type", on: "k2", text: "a" }, { act: "click", on: "k1" }], last: true });
	const brain = new Brain(async ({ onCall }: any) => {
		await Bun.sleep(20); const at = c.arguments.indexOf('{"act":"type"');
		onCall({ id: c.call_id, name: "mac", args: c.arguments.slice(0, at), whole: false }, 0);
		await new Promise<void>(r => finish = r); return reply([c]);
	}, null); brain.racing = false;
	const going = straight(brain, { mac: async ({ steps }: any, _: any, part: string) => { did.push([part, ...steps.map((s: any) => s.act)]); return { out: "ok" }; } });
	await until(() => finish); expect(did).toEqual([["more", "click"]]); await Bun.sleep(5); finish(); await going;
	expect(did).toEqual([["more", "click"], ["end", "type", "click"]]);
});
test("asked again when it's slow, one that fails doesn't take the other with it", async () => {
	const { SLOW } = await import("../server/astra.ts"), was = { ...SLOW }; for (const m in SLOW) SLOW[m] = [1, 1];
	for (const bad of [0, 1]) {
		let n = 0; const brain = new Brain(async ({ signal }: any) => { const me = n++; await Bun.sleep(me === bad ? 5 : 20); if (me === bad) throw new Error("no"); signal.throwIfAborted(); return { items: [], text: "Four." } as any; }, null);
		expect((await brain.run({ typed: "x", at: 0, items: [] } as any, [], {} as any, Promise.resolve(), new AbortController().signal, { phase: () => {} })).say).toBe("Four."); expect(n).toBe(2);
	}
	Object.assign(SLOW, was);
});
test("a lost connection after a step went out is never answered by asking for it all again", async () => {
	let asks = 0; const did: any[] = [], c = call("mac", { steps: [click] });
	const brain = new Brain(async ({ items, onCall }: any) => {
		if (asks++) { expect(JSON.stringify(items)).toContain(c.call_id); return reply([], "Done."); }
		onCall({ id: c.call_id, name: "mac", args: '{"steps":[{"act":"click","on":"k1"},', whole: false }, 0); await Bun.sleep(20); throw Error("closed");
	}, null); brain.racing = false;
	expect(await straight(brain, { mac: async (a: any) => { did.push(a); return { out: "ok" }; } })).toEqual({ say: "Done." });
	expect(asks).toBe(2); expect(did).toHaveLength(1);
});
test("a step released during retry backoff goes into the next request with its result", async () => {
	const sent: any[][] = [], gate = Promise.withResolvers<void>(), c = call("mac", { steps: [click] });
	const brain = new Brain(async ({ items, onCall }) => {
		sent.push(items);
		if (sent.length > 1) return reply([], "Done.");
		onCall!({ id: c.call_id, name: c.name, args: c.arguments, whole: true }, 0);
		setTimeout(gate.resolve, 10);
		throw Error("closed");
	}, null); brain.racing = false;
	let clicks = 0;
	await brain.run({ typed: "click", at: 0, items: [] }, [], { mac: async () => { clicks++; return { out: "Clicked." }; } }, gate.promise, new AbortController().signal);
	expect(clicks).toBe(1); expect(sent).toHaveLength(2);
	expect(sent[1].slice(-2)).toEqual([c, { type: "function_call_output", call_id: c.call_id, output: "Clicked." }]);
});
test("what was read in one app is still there in the next, nothing already sent changes, and circles end", async () => {
	const sent: any[][] = []; let n = 0;
	const look = async () => ({ out: "Here.", more: [{ type: "input_text", text: `FRONT invoice ${Math.min(n, 3)}` }, { type: "input_image", image_url: "data:," + n, detail: "high" }] as any });
	const brain = new Brain(async ({ items }) => { sent.push([...items]); n++; return reply([{ ...call("look"), call_id: "c" + n }]); }, null); brain.racing = false;
	expect((await straight(brain, { look })).say).toContain("same place"); expect(n).toBe(6);
	expect(JSON.stringify(sent[3])).toContain("invoice 1"); for (let i = 1; i < 4; i++) expect(sent[i].slice(0, sent[i - 1].length).every((x, j) => x === sent[i - 1][j])).toBe(true);
	expect(JSON.stringify(sent.at(-1)).match(/input_image/g)!.length).toBeLessThan(18); expect(JSON.stringify(sent.at(-1))).toContain("done exactly this before");
});
test("an id from another window isn't used, and nothing is handed in over a question that just came up", async () => {
	const front = { window: { id: 1, app: "A" }, complete: true, controls: ['k1 textField "Name" [1,1 9x9]', 'k2 button "Sign up" [1,20 9x9]'] }, sent: any[] = []; let now: any = front;
	const control: InstanceType<typeof Control> = new Control(({ id, call }: any) => { sent.push(call); queueMicrotask(() => control.reply(id, call.message === "see" ? now : { status: "done", left: 0, outcomes: call.steps.map((_: any, step: number) => ({ step, status: "done" })) })); }, () => {}, () => {});
	const go = (steps: any[]) => control.run(steps, new AbortController().signal, false, { front } as any), form = [{ act: "type", on: "k1", text: "Al" }, { act: "click", on: "k2" }];
	expect(await go([{ act: "click", on: "k9" }])).toBe("stale"); expect(sent).toEqual([]);
	expect(await go(form)).toBe("done"); now = { ...front, controls: [...front.controls, 'k3 button "Accept cookies"'] }; sent.length = 0;
	expect(await go(form)).toBe("stale"); expect(sent.filter(c => c.message === "do").map(c => c.steps.length)).toEqual([1]);
});
test("asked to ask less, Riff still asks before what can't be taken back, and nothing else", () => {
	for (const s of ["Delete the old one?", "Publish it now?", "Should I buy two?", "Click to confirm: go on?", "Empty the trash?", "Push it live?", "Post the announcement?", "Check out?", "Close your account?"]) expect([s, forGood.test(s)]).toEqual([s, true]);
	for (const s of ["Send that to the thread?", "Merge the branch?", "Move it to the Trash?", "Turn on screen recording for it?", "Remove the border?", "Reset the zoom?"]) expect([s, forGood.test(s)]).toEqual([s, false]);
});
