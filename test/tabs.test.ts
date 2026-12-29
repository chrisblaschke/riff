import { expect, test } from "bun:test";
import { List } from "../server/mac/list.ts";
import { Tabs } from "../server/mac/tabs.ts";

// Another app is in front, and the page is open in a Chrome window behind it.
function open(...pages: { url: string; items: object[] }[]) {
	const list = new List(), tabs = new Tabs(), sent: any[] = [];
	tabs.use(list); list.take({ all: true, front: 1, parts: { "menu 1": { app: "Editor", pid: 1, items: [{ p: ["View", "Zoom In"] }] } } });
	let run = 0; const say = (m: object) => page.receive({ run, ...m });
	const page = tabs.connect((m: any) => { sent.push(m); if (m.type === "tabs") run = m.run; if (m.type === "set") queueMicrotask(() => say({ type: "did", id: m.id, ok: true, changed: [`"${m.name}" went from 35 to ${m.value}`] })); });
	tabs.listen(true); pages.forEach((p, i) => say({ type: "tab", tab: i + 1, all: true, title: "Studio", ...p }));
	return { list, tabs, say, sent: () => sent.filter(m => m.type !== "tabs") };
}
const slider = (id: string, n: string, range: number[]) => ({ id, n, r: "Slider", range }), signal = new AbortController().signal;
const page = { url: "http://control.test/control", items: [slider("w1-1", "Room volume", [0, 100]), slider("w1-2", "Clip volume", [-12, 6]), { id: "w1-3", n: "Next song", r: "Button" }] };

test("a slider in a page behind another app is offered for his words, and set to an exact value", async () => {
	const { list, tabs, sent } = open(page), hints = list.hints("Open the control page and turn the TV volume all the way down, or the music volume all the way down");
	expect(hints).toContain('w1-1 slider "Room volume"'); expect(hints).toContain('w1-2 slider "Clip volume"');
	expect(await tabs.press({ act: "set", on: "w1-1", value: 0 }, signal)).toEqual({ status: "done", changed: ['"Room volume" went from 35 to 0'] });
	expect(sent()).toEqual([expect.objectContaining({ type: "set", tab: 1, on: "w1-1", name: "Room volume", value: 0 })]);
});
test("a slider is never clicked, and nothing moves when two look the same", async () => {
	const one = open(page), two = open(page, { url: page.url, items: [slider("w2-1", "Room volume", [0, 100])] });
	expect((await one.tabs.press({ act: "click", on: "w1-1" }, signal)).status).toBe("failed");
	expect((await one.tabs.press({ act: "set", on: "w1-3", value: 0 }, signal)).status).toBe("failed");
	expect((await two.tabs.press({ act: "set", on: "w1-1", value: 0 }, signal)).why).toContain("Ask which one");
	expect([...one.sent(), ...two.sent()]).toEqual([]);
});
test("a tab that moves on has none of its old page's controls, and only one tab is in front", () => {
	const { list, say } = open(page, { url: "http://one.test/", items: [] }), has = () => list.hints("room volume").includes("w1-1");
	expect(has()).toBe(true);
	say({ type: "tab", tab: 1, title: "Elsewhere", url: "http://two.test/", front: true, all: true }); expect(has()).toBe(false); expect(list.part("page 1")?.front).toBe(true);
	say({ type: "front" }); expect(list.part("page 1")?.front).toBe(false);
	say({ type: "tab", tab: 1, gone: true }); expect(list.part("page 1")).toBeUndefined();
});
test("only the newest browser is heard, and nothing from before a session counts", () => {
	const list = new List(), tabs = new Tabs(), old: any[] = [], now: any[] = []; let closed = 0; tabs.use(list);
	const a = tabs.connect(m => { old.push(m); }, () => { closed++; }); tabs.listen(true); a.receive({ type: "tab", tab: 1, run: old.at(-1).run, all: true, title: "Studio", ...page });
	const b = tabs.connect(m => { now.push(m); });
	expect([closed, old.at(-1).on, now.at(-1).on, list.part("page 1")]).toEqual([1, false, true, undefined]);
	a.receive({ type: "tab", tab: 1, run: now.at(-1).run, all: true, title: "Studio", ...page }); a.gone(); expect(list.part("page 1")).toBeUndefined();
	const before = now.at(-1).run; tabs.listen(false); tabs.listen(true);
	b.receive({ type: "tab", tab: 1, run: before, all: true, title: "Studio", ...page }); expect(list.part("page 1")).toBeUndefined();
	b.receive({ type: "tab", tab: 1, run: now.at(-1).run, all: true, title: "Studio", ...page }); expect(list.part("page 1")).toBeDefined();
});
test("stopping him tells the page to drop what's left", async () => {
	const tabs = new Tabs(), sent: any[] = [], off = new AbortController(); tabs.use(new List());
	const b = tabs.connect(m => { sent.push(m); }); tabs.listen(true); b.receive({ type: "tab", tab: 1, run: sent.at(-1).run, all: true, title: "Studio", ...page });
	const doing = tabs.press({ act: "set", on: "w1-1", value: 0 }, off.signal); off.abort();
	expect((await doing).status).toBe("couldn't confirm"); expect(sent.at(-1)).toMatchObject({ type: "cancel", id: sent.at(-2).id, tab: 1 });
});
