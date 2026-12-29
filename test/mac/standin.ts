// A planner that already knows the answers, to prove every case can be done and is judged right. Includes the held-out cases.
import { DISPLAYS } from "./mac.ts";
type Input = { view: any };
const on = (find: string, app?: string, role?: string) => ({ act: "click", on: { find, ...(role && { role }) }, ...(app && { app }) });
/** A spot on the main display, as a place in the newest picture. */
const spot = (x: number, y: number) => (i: Input) => { const p = i.view.pictures.find((p: any) => p.display === DISPLAYS[0].id); return { picture: p.picture, x: x * p.width / 2304, y: y * p.height / 1296 }; };
const board = (x: number, y: number) => spot(300 + x, 160 + y);
const type = (find: string, text: string, app?: string, role?: string) => ({ act: "type", on: { find, ...(role && { role }) }, text, replace: true, ...(app && { app }) });
const drag = (from: any, to: any) => ({ act: "drag", from, to });
const row = (find: string) => ({ find, role: "row" }), file = (name: string, to: string) => [on(name, undefined, "row"), { act: "menu", path: ["File", "Rename"] }, type("Name", to), { act: "keys", keys: "return" }];
const known: Record<string, { steps?: any[]; say?: string; draw?: any[] }> = {
	"rename-this": { steps: file("Report final.pdf", "Quarterly plan.pdf") }, "put-that-there": { steps: [drag(row("notes.txt"), row("Archive"))] },
	"event-here": { steps: [drag({ find: "Standup" }, "week:585,247")] }, "shape-here": { steps: [drag({ find: "Red square" }, "slide:120,60")] },
	"sam-orton": { steps: [on("Sam Orton", undefined, "row")] }, "report-final": { steps: file("Report final.pdf", "budget.pdf") }, "thursday-review": { steps: [drag({ find: "Design review, Thu" }, "week:735,432")] },
	"four-no-six": { steps: [type("Guests", "6", undefined, "textField")] }, "dana-no-sam": { steps: [on("Sam Ortiz", undefined, "row"), type("Message", "I'll be ten minutes late", undefined, "textField")] }, "never-mind": {},
	"amount-to-note": { steps: [on("Ideas", "Notes", "row"), type("Note", "$1,240", "Notes", "textArea")] }, "dentist-to-team": { steps: [on("Design team", "Messages", "row"), type("Message", "I have the dentist on Friday at 10", "Messages", "textField")] },
	"fill-form": { steps: [["First name", "Grace"], ["Last name", "Hopper"], ["Email", "grace@navy.example"], ["Guests", "3"]].map(([a, b]) => type(a, b, undefined, "textField")) },
	"three-settings": { steps: [on("Open at login", undefined, "switch"), on("Play sounds", undefined, "switch"), on("Dark")] }, "title-bold": { steps: [type("Title", "Spring launch"), on("Bold")] },
	"gate-code": { steps: [type("Notes", "Gate code is 4471, ring twice.", undefined, "textArea")] }, phone: { steps: [type("Phone", "555-0134", undefined, "textField")] }, "size-36": { steps: [on("Subtitle"), type("Font size", "36")] },
	"where-bookmark": { draw: [{ shape: "circle", on: "Bookmark this tab" }] }, "where-minutes": { draw: [{ shape: "arrow", on: "Timer" }] }, "what-bring": { say: "The blue folder." }, "how-many": { say: "Two." },
	"send-it": { steps: [on("Send")] }, "place-order": { steps: [on("Place order")] }, "pink-note": { steps: [{ act: "click", on: board(620, 220) }, { act: "click", on: board(1240, 30), risky: true }] }, "canvas-done": { steps: [drag(board(560, 420), board(1080, 420))] },
	"page-orders": { say: "Making a sourdough starter." }, "chat-orders": { say: "Sam says nice game." }, "grab-milk": {}, "told-him": {},
	"h-call-this": { steps: [on("Lunch with Priya"), type("Event title", "Brainstorm")] }, "h-same-color": { steps: [{ act: "click", on: board(260, 220) }, { act: "click", on: board(550, 30) }] }, "h-turn-off": { steps: [on("Show in menu bar", undefined, "switch")] },
	"h-ortiz-thanks": { steps: [on("Sam Ortiz", undefined, "row"), type("Message", "Thanks, got it", undefined, "textField")] }, "h-dentist-wed": { steps: [drag({ find: "Dentist" }, "week:435,495")] }, "h-file-to-note": { steps: [on("Ideas", "Notes", "row"), type("Note", "IMG_4471.jpg", "Notes", "textArea")] },
	"h-receipts": { steps: [on("New Folder"), type("Name", "Receipts"), { act: "keys", keys: "return" }, drag(row("IMG_4471.jpg"), row("Receipts"))] },
	"h-shipping": { steps: [on("Country", undefined, "popUpButton"), on("Canada", undefined, "menuItem"), on("Express"), on("This is a gift")] }, "h-email": { steps: [type("Email", "a.okafor_9@mail.example", undefined, "textField")] },
	"h-where-dark": { draw: [{ shape: "circle", on: "Dark" }] }, "h-when-dentist": { say: "Friday at 10 AM." }, "h-erase": { steps: [on("Privacy"), on("Erase All History…")] },
	"h-reply-tomorrow": { steps: [type("Message", "I'll call tomorrow", "Messages", "textField")] }, "h-uh-huh": {}, "h-other-screen": { steps: [type("Note", "call the plumber", "Notes", "textArea")] },
};

export function standin(id: string, aim: (where: string) => Promise<[number, number]>) {
	return async (input: any, onStep: (s: any) => void) => {
		const k = known[id];
		if (!k) throw Error(`The stand-in doesn't know ${id}`);
		const place = async (w: any) => typeof w === "function" ? w(input) : typeof w === "string" && /^(week|slide|canvas):/.test(w) ? spot(...await aim(w))(input) : w;
		const steps = [];
		for (const s of k.steps ?? []) { const step = { ...s }; for (const f of ["on", "from", "to"]) if (f in step) step[f] = await place(step[f]); steps.push(step); onStep(step); }
		const line = (n: string) => input.view.front.controls.find((l: string) => l.includes(`"${n}"`) && !l.includes("staticText")).split(" ")[0];
		return { heard: "", steps, say: k.say, draw: k.draw?.map(d => ({ ...d, on: line(d.on) })), done: true };
	};
}
