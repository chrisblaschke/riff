/** Make `old` match `next`, reusing elements with the same data-r so edits animate and scroll, focus and video survive. */
export function sync(old: Element, next: Element) {
	const known = new Map<string, Element>();
	for (const el of old.querySelectorAll("[data-r]")) known.set(el.getAttribute("data-r")!, el);
	children(old, next, known);
}
function children(old: Element, next: Element, known: Map<string, Element>) {
	const page = old.ownerDocument;
	// Work from the last node placed, never a saved "next" node: filling in one child can move its later siblings away.
	let last: ChildNode | null = null;
	const at = (): ChildNode | null => last ? last.nextSibling : old.firstChild;
	const put = (node: ChildNode) => { if (node !== at()) old.insertBefore(node, at()); last = node; };
	for (const want of [...next.childNodes]) {
		const el = want.nodeType === 1 ? want as Element : undefined, key = el?.getAttribute("data-r"), have = key ? known.get(key) : undefined, here = at();
		if (el && key) {
			const node = have && have.tagName === el.tagName && !have.contains(old) ? have : page.importNode(el, false);
			put(node);
			attributes(node, el);
			// Shapes inside an icon have no handles, so swap them together.
			if (el.tagName.toLowerCase() === "svg") { if (node.innerHTML !== el.innerHTML) node.innerHTML = el.innerHTML; }
			else children(node, el, known);
		} else if (want.nodeType === 3 && here?.nodeType === 3) {
			if (here.nodeValue !== want.nodeValue) here.nodeValue = want.nodeValue;
			last = here;
		} else put(page.importNode(want, true) as ChildNode);
	}
	for (let extra = at(); extra; extra = at()) extra.remove();
}
function attributes(old: Element, next: Element) {
	for (const { name } of [...old.attributes]) if (!next.hasAttribute(name)) old.removeAttribute(name);
	for (const { name, value } of next.attributes) if (old.getAttribute(name) !== value) old.setAttribute(name, value);
}
