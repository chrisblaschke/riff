// His words turned into one real control, or handed to the model when there's any doubt.
import { expect, test } from "bun:test";
import { List } from "../server/mac/list.ts";
import type { View } from "../server/mac/plan.ts";

const apps = [{ name: "Notes", running: true }, { name: "Sketchpad", running: true }];
const view = { front: { window: { id: 4, pid: 9, app: "Sketchpad" }, controls: ['k1 button "Zoom In"'] } } as unknown as View;
function made(more = {}) {
	const l = new List();
	l.take({ all: true, front: 9, parts: {
		"menu 9": { app: "Sketchpad", pid: 9, items: [{ p: ["View", "Zoom In"], k: "cmd++" }, { p: ["View", "Show Grid"], off: true }, { p: ["Sketchpad", "Settings…"] }, { p: ["File", "Export…"] }, { p: ["File", "Delete Drawing"] }, { p: ["File", "Close"] }, { p: ["View", "Layers"] }, { p: ["Edit", "Copy"] }] },
		"menu 8": { app: "Notes", pid: 8, items: [{ p: ["View", "Show Folders"] }] },
		"window 4": { app: "Sketchpad", pid: 9, window: 4, title: "One", controls: [{ id: "k1", r: "Button", n: "Zoom In" }, { id: "k2", r: "Button", n: "Send" }, { id: "k3", r: "PopUpButton", n: "Paper size", has: ["Letter", "Legal"] }, { id: "k4", r: "Tab", n: "Layers" }, { id: "k5", r: "Link", n: "Help centre" }, { id: "k6", r: "Link", n: "Read more" }, { id: "k7", r: "Link", n: "Read more" }], ...more },
	} });
	return l;
}
test("only one plain, harmless thing in front of him is done without a model", () => {
	const l = made(), step = (s: string) => l.exact(s, view, apps)?.step;
	expect(step("Zoom in.")).toEqual({ act: "menu", focusPid: 9, focusWindow: 4, path: ["View", "Zoom In"], app: "Sketchpad" });
	expect(step("Can you open settings please?")).toEqual({ act: "menu", focusPid: 9, focusWindow: 4, path: ["Sketchpad", "Settings…"], app: "Sketchpad" });
	expect(step("click on the paper size button")).toEqual({ act: "click", on: "k3", window: 4, focusPid: 9, focusWindow: 4 });
	expect(step("open notes")).toEqual({ act: "open", app: "Notes", front: true });
	for (const s of [
		"zoom", "don't zoom in", "zoom in, no, out", "zoom in and then export", "should I zoom in", "zoom in on the logo", "I clicked zoom in", // not that, or more than that
		"click send", "click delete drawing", "click close", "click copy", // may last, or nobody can tell
		"show grid", "show folders", "click read more", "click layers", "click legal", "open sketch", "zoom in in Notes", "settings", // off, another app's, two of them, only seen before
	]) expect([s, step(s)]).toEqual([s, undefined]);
	expect(l.exact("click paper size", undefined, apps)).toBeUndefined();
	expect(l.exact("click paper size", { front: { window: { id: 5, pid: 9 } } }, apps)).toBeUndefined();
	expect(l.exact("click paper size", { front: { window: { id: 4, pid: 8 } } }, apps)).toBeUndefined();
	expect(l.exact("zoom in", { front: { window: { id: 7, pid: 8 } } }, apps)).toBeUndefined();
	expect(l.exact("show me settings", view, apps)).toBeUndefined();
	expect(l.exact("click export", view, apps)).toBeUndefined();
	expect(made({ hidden: true }).exact("click paper size", view, apps)).toBeUndefined();
	for (const n of ["Continue", "Confirm", "Save", "Log in", "Apply", "Add to cart", "Sign in", "Next"]) {
		expect(made({ controls: [{ id: "k8", r: "Link", n }] }).exact("click " + n, view, apps)).toBeUndefined();
	}
	expect(made({ controls: [{ id: "k8", r: "TextField", v: "Today" }] }).exact("click Today", view, apps)).toBeUndefined();
	expect(made({ more: 40 }).exact("click paper size", view, apps)).toBeUndefined(); // there may be another further down
	expect(l.exact("show me where the send button is", view, apps)?.mark).toEqual({ shape: "circle", on: "k2", color: "red" });
	expect(l.exact("where is export", view, apps)?.mark).toEqual({ shape: "circle", on: { menu: ["File", "Export…"], app: "Sketchpad" }, color: "red" });
});
test("a shared slider label never hides another tab's choice", () => {
	const l = made();
	for (const [tab, title] of [[1, "Kitchen"], [2, "Deck"]] as const) {
		l.set(`page ${tab}`, { title, path: "/controls", controls: [{ id: `w${tab}-1`, r: "Slider", n: "Room volume", range: [0, 100] }] });
	}
	const hints = l.hints("turn room volume down", view);
	expect(hints).toContain('tab "Kitchen"'); expect(hints).toContain('tab "Deck"');
	expect(l.exact("click Room volume", view, apps)).toBeUndefined();
});
test("the model gets the few that fit his words, with how to reach them, and only what changed is read again", () => {
	const l = made(), near = (s: string) => l.hints(s, view).split("\n");
	expect(near("open the preferences")[0]).toStartWith('menu ["Sketchpad","Settings…"]');
	expect(near("make it legal paper")[0]).toStartWith('choice "Legal" in k3 "Paper size"');
	expect(near("remove this drawing")[0]).toContain("Delete Drawing");
	expect(near("zoom in").some(x => x.startsWith("k1 "))).toBe(false); // FRONT has it
	expect(l.hints("what's the weather in Tulsa", view)).toBe("");
	l.take({ parts: { "window 4": null } });
	expect(l.exact("click paper size", view, apps)).toBeUndefined(); expect(l.exact("zoom in", view, apps)?.step?.act).toBe("menu");
});
