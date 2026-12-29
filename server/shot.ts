import { chromium, type Browser, type Page } from "playwright-core";
import { toHtml, withMedia, type Doc } from "./doc.ts";
let browser: Promise<Browser> | undefined;
async function render<T>(doc: Doc, width: number, use: (page: Page) => Promise<T>, dir?: string): Promise<T> {
	browser ??= chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--disable-gpu"] });
	const b = await browser.catch(e => { browser = undefined; throw e; });
	if (!b.isConnected()) { browser = undefined; return render(doc, width, use, dir); }
	const page = await b.newPage({ viewport: { width, height: 900 }, javaScriptEnabled: false });
	try {
		// The page is model-written, so it gets no scripts and no network beyond Google Fonts.
		await page.route("**/*", r => /^https:\/\/fonts\.(googleapis|gstatic)\.com\//.test(r.request().url()) ? r.continue() : r.abort());
		await page.setContent(await withMedia(toHtml(doc, true, true), dir), { waitUntil: "load", timeout: 8000 });
		return await use(page);
	} finally { await page.close(); }
}

/** What the page looks like now, as a data URL. */
export const screenshot = (doc: Doc, dir?: string, width = 1440) => render(doc, width, async page => {
	const height = Math.min(4000, await page.evaluate(() => document.documentElement.scrollHeight));
	return "data:image/jpeg;base64," + (await page.screenshot({ type: "jpeg", quality: 80, clip: { x: 0, y: 0, width, height }, fullPage: true })).toString("base64");
}, dir);

/** Text that can't be read against its background (under 3:1). Skips text over images and gradients, where this can't tell. */
export const unreadable = (doc: Doc) => render(doc, 1280, page => page.evaluate(() => {
	const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
	canvas.canvas.width = canvas.canvas.height = 1;
	const rgba = (c: string) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = c; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data]; };
	const light = (c: number[]) => { const [r, g, b] = c.map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
	const bad: { id: string; what: string }[] = [];
	for (const el of document.querySelectorAll("[data-r]")) {
		if (el.closest("svg") || ![...el.childNodes].some(n => n.nodeType === 3 && n.nodeValue!.trim())) continue;
		const s = getComputedStyle(el), r = el.getBoundingClientRect();
		if (!r.width || !r.height || s.visibility === "hidden" || s.opacity === "0") continue;
		let back = "rgb(255,255,255)", known = true;
		for (let p: Element | null = el; p; p = p.parentElement) {
			const ps = getComputedStyle(p);
			if (ps.backgroundImage !== "none" || ps.position === "absolute" || ps.position === "fixed") { known = false; break; }
			const c = rgba(ps.backgroundColor);
			if (c[3] > 250) { back = ps.backgroundColor; break; }
			if (c[3] > 8) { known = false; break; }
		}
		if (!known) continue;
		const a = light(rgba(s.color)), b = light(rgba(back)), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
		if (ratio < 3) bad.push({ id: el.getAttribute("data-r")!, what: `${el.tagName.toLowerCase()}${el.classList[0] ? "." + el.classList[0] : ""} "${el.textContent!.trim().slice(0, 40)}" ${s.color} on ${back}, ${ratio.toFixed(1)}:1` });
	}
	return bad;
}));
