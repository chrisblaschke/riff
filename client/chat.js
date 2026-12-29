// The conversation with Riff on the Mac, to read back. It adds new turns by itself.
const chat = document.getElementById("chat");
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; e.textContent = text; return e; };
let shown = "";
async function load() {
	const r = await fetch("/chat.json").catch(() => undefined);
	if (!r?.ok) return;
	const raw = await r.text();
	if (raw === shown) return;
	const turns = JSON.parse(raw), first = !shown, low = innerHeight + scrollY > document.body.scrollHeight - 120, open = new Set([...document.querySelectorAll("details[open]")].map(d => d.dataset.id));
	shown = raw;
	const out = []; let day = "";
	for (const t of turns) {
		const at = new Date(t.at), d = at.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
		if (d !== day) out.push(el("div", "day", day = d));
		if (t.fresh) { out.push(el("div", "day", "Started fresh")); continue; }
		if (t.you) out.push(el("div", "me", t.you));
		out.push(el("div", "time", at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })));
		for (const [n, p] of t.parts.entries()) {
			if (p.kind !== "did") { out.push(el("div", "riff", [p.text, p.options?.join(" / ")].filter(Boolean).join("\n"))); continue; }
			const box = el("details", "", ""), id = box.dataset.id = t.id + n; box.open = open.has(id);
			box.append(el("summary", "", p.text), el("pre", "", p.detail ?? "")); out.push(box);
		}
	}
	if (!out.length) out.push(el("div", "day", "Nothing said yet."));
	chat.replaceChildren(...out);
	if (first || low) scrollTo(0, document.body.scrollHeight);
}
load(); setInterval(() => { if (!document.hidden) load(); }, 2000);
