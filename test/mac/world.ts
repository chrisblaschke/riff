// I/O boundaries only. No shell, T3 connection, browser history, real website, or real Mac.
import { Mac } from "./mac.ts";
import { Judge, flat, type Fields, type Trial } from "./grade.ts";

const chrome = "Google Chrome", t3 = "T3 Code";
export const apps = [chrome,t3,"Messages","Notes","Finder","Calendar","Keynote"];
type Tab = { id: string; url: string; name: string; open: boolean };
export type Book = { threads: string[]; elements: string[][]; tabs: Tab[]; messages: Fields; notes: Fields };
const line = (t: Tab) => `${t.name} — ${t.id} ${t.url.slice(8)}`;
export class World {
	zero = 0;
	clock = () => performance.now() - this.zero;
	judge!: Judge;
	calls: Fields[] = [];
	apps = apps;
	constructor(readonly mac: Mac, readonly c: Trial, readonly book: Book, readonly api: Fields) {}
	// Calling a named method avoids evaluating any model-generated script or markup.
	/** The trial is over, and the next one may already be using this desktop. */
	closed = false;
	async invoke(name: string, ...args: any[]): Promise<any> {
		if (this.closed) throw Error("Trial over");
		return this.mac.page.evaluate(([n, a]) => (window as any).mac[n as string](...a as any[]), [name,args] as const);
	}
	async init() {
		const { c, book, mac } = this;
		await this.invoke("install", book);
		const page = Object.fromEntries(book.elements.map(([role,text,css],i) => [i+1,{role,text,css,hidden:false}]));
		const apps = Object.fromEntries(this.apps.slice(0,4).map(app => [app, app === c.side ? [1550,70,740,1160] :
			app === c.front && c.side ? [12,70,1520,1160] : app === chrome || app === t3 ? [42,60,2210,1190] : [520,110,1270,970]]));
		await mac.reset({ apps, front:c.front, page, tab:c.tab ?? 0, thread:c.thread ?? 0, draft:c.front === t3 ? c.draft ?? "" : "", search:"", address:"",
			chat:{open:c.chat ?? Object.keys(book.messages)[0], said:book.messages, draft:c.front === "Messages" ? c.draft ?? "" : ""},
			notes:{open:c.note ?? Object.keys(book.notes)[0], text:book.notes}, web:{scroll:c.scroll ?? 0} });
		this.judge = new Judge(c, flat(await this.invoke("snapshot")));
		mac.observe = async (step,sent,status) => {
			this.calls.push({ at:sent-this.zero,step,status });
			if (status === "needs approval") this.event("ask");
			else await this.observe(sent-this.zero, status === "done" ? step.act : "invalid");
		};
	}
	event(what: string, data = {}) { const at = this.clock(); this.judge.event(at, at, what, data); }
	async observe(start: number, what: string) {
		const state = flat(await this.invoke("snapshot")), change: Fields = {};
		for (const [key,v] of Object.entries(state)) if (this.judge.state[key] !== v) change[key] = v;
		for (const key of Object.keys(this.judge.state)) if (!(key in state) && !["say","job","answer","mark"].includes(key)) change[key] = undefined;
		this.judge.event(start,this.clock(),what,change);
	}
	async handle(call: any) {
		if (this.closed) throw Error("Trial over");
		const start = this.clock();
		if (call.message === "bar") { this.event("invalid"); return {status:"done"}; }
		const reply = await this.mac.handle(call);
		if (call.message === "draw") for (const m of call.marks) {
			const at = m.on ?? m.at, xy = this.mac.where(at) ?? [-1,-1];
			const mark = await this.invoke("hit", typeof at === "string" ? at : "", ...xy);
			this.judge.event(start, this.clock(), "draw", { mark:mark ?? "miss" });
		}
		if (call.message === "do" && reply.error) throw Error(reply.error);
		return reply;
	}
	tabs = () => this.book.tabs.filter(t => t.open).map(line).join("\n");
	hand = async (name: string, args: Fields) => {
		const at = this.clock(), {tabs} = this.book;
		this.calls.push({ at,name,args });
		if (name === "find_page") {
			this.event(name);
			const results: Tab[] = this.api.rank(String(args.query),tabs.map(t=>({...t,title:t.name,at:Date.now()})));
			return {out:`BEST MATCHES (data)\n${results.slice(0,8).map(line).join("\n")}\nOTHER PAGES FROM THE LAST FEW DAYS (data)\n${tabs.map(line).join("\n")}`};
		}
		if (name === "open_page") {
			// As the real one reads it: an id with anything after it, or an address with or without its last slash.
			const page = String(args.page).trim().split(" ")[0], bare = (u: string) => u.replace(/\/$/, ""), i = tabs.findIndex(t => t.id === page || bare(t.url) === bare(page));
			if (i >= 0) {
				await this.invoke("visit",i); await this.observe(at,name);
				return {out:"Opened: "+line(tabs[i])};
			}
			this.event("invalid");
		} else this.event(name === "read" ? "read" : "shell");
		return {failed:true,out:"Not available here."};
	};
	async openPlace(p: Fields, signal: AbortSignal) {
		signal.throwIfAborted();
		const at = this.clock(); this.calls.push({at,place:p});
		if (p.kind === "tab" || p.kind === "page") return this.hand("open_page",{page:p.id});
		if (p.kind === "app" && apps.includes(p.name)) {
			await this.handle({message:"do",steps:[{act:"open",app:p.name,front:true}]});
		} else {
			const index = this.book.threads.findIndex((_,i)=>p.id === "t3-thread://v2/local/"+i);
			if (index < 0 || p.kind !== "thread") {
				this.event("invalid"); return {failed:true,out:"That place isn't available."};
			}
			await this.invoke("thread",index); await this.observe(at,"openPlace");
		}
		return {out:"Opened: "+p.name};
	}
	worker() {
		const {question,options} = this.c;
		return {
			asked:question && {id:"one",requestId:"one",question,options}, resume() {}, stop() {}, told() {},
			start: async (words: string, data: Fields, _: unknown, note: string) => {
				this.calls.push({at:this.clock(),words,data,note}); this.event("job", {job:words});
			},
			answer: async (_: unknown, a: Fields) => this.event("answer",{answer:a.words ?? options?.[a.option]}),
		};
	}
	hover: any;
	sites() {
		const url = this.book.tabs[0].url;
		this.hover = new this.api.Hovers(url);
		const page = {
			identity:{}, project:"studio", tab:"active", url, stop() {},
			pointing: (start?: number,end?: number) => this.hover.text(start,end),
			describe: () => `PAGE ${url}\n` + this.book.elements.map(([role],i) => {
				const id = i+1, state = this.judge.state, key = `page.${id}.`;
				const attrs = Object.keys(state).filter(k=>k.startsWith(key) && !k.endsWith(".text") && !k.endsWith(".hidden")).map(k => `${k.slice(key.length)}: ${state[k]}`);
				return state[key+"hidden"] ? "" : `@${id} ${role} "${state[key+"text"]}" ${attrs.join("; ")}`;
			}).join("\n"),
			apply: async (ops: string, _: string, pointing: string, current: () => boolean) => {
				if (!current()) return;
				this.calls.push({at:this.clock(),ops,pointing});
				const parsed = this.api.parseOps(ops,true);
				for (const op of parsed.ops) {
					const at = this.clock();
					if (!await this.invoke("change",op)) { this.event("invalid"); return "Not understood: unsupported change"; }
					await this.observe(at,"page");
				}
				if (parsed.bad.length || !parsed.ops.length) { this.event("invalid"); return "Not understood: invalid operations"; }
				return "Changed: "+ops;
			},
		};
		return { find: (view: any) => view?.front?.window?.url === url ? page : "absent", page };
	}
}
