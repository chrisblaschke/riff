type Card = { id?: string; heading: string; text: string; details?: string; options?: string[]; link?: string };
type Packet = { card?: Card; cards?: Card[]; pending?: string | null };

export function agentPanel(send: (m: object) => void) {
	const panel = document.getElementById("agents")!, toggle = document.getElementById("agentsBtn")!;
	const feed = document.getElementById("agentFeed")!;
	let pending: string | null | undefined, cards: Card[] = [];
	function show(open: boolean) {
		panel.hidden = !open;
		toggle.setAttribute("aria-expanded", String(open));
	}
	toggle.onclick = () => show(!!panel.hidden);
	document.getElementById("agentsClose")!.onclick = () => { show(false); toggle.focus(); };
	panel.addEventListener("keydown", e => {
		if (e.key === "Escape") { e.stopPropagation(); show(false); toggle.focus(); }
	});
	function row(card: Card) {
		const li = document.createElement("li"), title = document.createElement("strong"), text = document.createElement("p");
		title.textContent = card.heading;
		text.textContent = card.text;
		li.append(title, text);
		if (card.link?.startsWith("https://")) {
			const a = document.createElement("a");
			a.href = card.link; a.target = "_blank"; a.rel = "noreferrer"; a.textContent = "Open in T3 ↗";
			li.append(a);
		}
		if (card.details) {
			const details = document.createElement("details"), summary = document.createElement("summary"), pre = document.createElement("pre");
			summary.textContent = "Details"; pre.textContent = card.details;
			details.append(summary, pre); li.append(details);
		}
		if (pending && pending === card.id) {
			const add = (label: string, answer: string) => {
				const b = document.createElement("button"); b.textContent = label;
				b.onclick = e => { if (e.isTrusted) send({ type: "agentSelect", id: card.id, answer }); };
				li.append(b);
			};
			card.options?.forEach((o, i) => add((i + 1) + ". " + o, String(i + 1)));
			add("Dismiss", "");
		}
		return li;
	}
	return (m: Packet) => {
		if (m.cards) cards = m.cards;
		if ("pending" in m) pending = m.pending;
		if (m.card) {
			cards = [m.card, ...cards].slice(0, 24);
			if (m.card.id) pending = m.card.id;
			show(true);
			panel.scrollTop = 0;
		}
		feed.replaceChildren(...cards.map(row));
	};
}
