// Reads a mouse path as a shape. Pure geometry, no page, no timers.
export type Pt = { x: number; y: number; t: number };
export type Shape =
	| { kind: "tap" }
	| { kind: "loop"; hull: Pt[] }
	| { kind: "scribble" }
	| { kind: "line"; dir: "h" | "v"; at: number }
	| { kind: "box" };

export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
export const length = (p: Pt[]) => p.reduce((n, q, i) => i ? n + dist(p[i - 1], q) : 0, 0);
export function bounds(p: Pt[]) {
	const xs = p.map(q => q.x), ys = p.map(q => q.y), left = Math.min(...xs), top = Math.min(...ys), right = Math.max(...xs), bottom = Math.max(...ys);
	return { left, top, right, bottom, width: right - left, height: bottom - top };
}
/** Even spacing and a little smoothing, so speed and tremor don't look like corners. */
function resample(raw: Pt[], step: number) {
	const p = raw.map((q, i) => { const a = raw.slice(Math.max(0, i - 2), i + 3); return i && i < raw.length - 1 ? { x: a.reduce((n, r) => n + r.x, 0) / a.length, y: a.reduce((n, r) => n + r.y, 0) / a.length, t: q.t } : q; });
	const out = [p[0]];
	for (let i = 1, from = p[0]; i < p.length; i++) {
		let d = dist(from, p[i]);
		while (d >= step) {
			const k = step / d;
			from = { x: from.x + (p[i].x - from.x) * k, y: from.y + (p[i].y - from.y) * k, t: from.t + (p[i].t - from.t) * k };
			out.push(from); d = dist(from, p[i]);
		}
	}
	return out;
}
function turning(p: Pt[]) {
	let signed = 0, total = 0, sharp = 0;
	for (let i = 2; i < p.length; i++) {
		let a = Math.atan2(p[i].y - p[i - 1].y, p[i].x - p[i - 1].x) - Math.atan2(p[i - 1].y - p[i - 2].y, p[i - 1].x - p[i - 2].x);
		if (a > Math.PI) a -= 2 * Math.PI; else if (a < -Math.PI) a += 2 * Math.PI;
		signed += a; total += Math.abs(a); sharp = Math.max(sharp, Math.abs(a));
	}
	return { signed: Math.abs(signed) * 180 / Math.PI, total: total * 180 / Math.PI, sharp: sharp * 180 / Math.PI };
}
/** One flowing movement. Going somewhere, stopping and going on slows almost to nothing in between. */
function flowing(p: Pt[]) {
	const speeds: number[] = [];
	for (let i = 0, j = 0; i < p.length; i++) { while (j < p.length - 1 && p[j].t - p[i].t < 60) j++; if (p[j].t - p[i].t >= 60) speeds.push(dist(p[i], p[j]) / (p[j].t - p[i].t)); }
	const inner = speeds.slice(2, -2), mean = inner.reduce((n, v) => n + v, 0) / inner.length;
	return inner.length > 2 && Math.min(...inner) > mean * .22;
}
function hullOf(p: Pt[]) {
	const s = [...p].sort((a, b) => a.x - b.x || a.y - b.y), cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
	const half = (q: Pt[]) => { const h: Pt[] = []; for (const c of q) { while (h.length > 1 && cross(h.at(-2)!, h.at(-1)!, c) <= 0) h.pop(); h.push(c); } h.pop(); return h; };
	return [...half(s), ...half(s.reverse())];
}
const area = (h: Pt[]) => Math.abs(h.reduce((n, a, i) => { const b = h[(i + 1) % h.length]; return n + a.x * b.y - b.x * a.y; }, 0)) / 2;
export const inside = (h: Pt[], x: number, y: number) => {
	let hit = false;
	for (let i = 0, j = h.length - 1; i < h.length; j = i++) if ((h[i].y > y) !== (h[j].y > y) && x < (h[j].x - h[i].x) * (y - h[i].y) / (h[j].y - h[i].y) + h[i].x) hit = !hit;
	return hit;
};
/** Back-and-forth swings along the direction the path mostly runs. */
function swings(p: Pt[]) {
	const mx = p.reduce((n, q) => n + q.x, 0) / p.length, my = p.reduce((n, q) => n + q.y, 0) / p.length;
	let xx = 0, yy = 0, xy = 0;
	for (const q of p) { xx += (q.x - mx) ** 2; yy += (q.y - my) ** 2; xy += (q.x - mx) * (q.y - my); }
	const a = Math.atan2(2 * xy, xx - yy) / 2, v = p.map(q => (q.x - mx) * Math.cos(a) + (q.y - my) * Math.sin(a));
	const range = Math.max(...v) - Math.min(...v), least = Math.max(10, range * .3);
	let turns = 0, dir = 0, far = v[0];
	for (const x of v) {
		if (!dir) { if (Math.abs(x - far) > least) { dir = Math.sign(x - far); far = x; } }
		else if ((x - far) * dir > 0) far = x;
		else if ((far - x) * dir > least) { turns++; dir = -dir; far = x; }
	}
	return { turns, range };
}
function loop(p: Pt[], strict: boolean): Pt[] | undefined {
	const hull = hullOf(p), around = length([...hull, hull[0]]), size = around / Math.PI;
	if (size < (strict ? 75 : 36) || dist(p[0], p.at(-1)!) > size * (strict ? .3 : .55)) return;
	const { signed, total, sharp } = turning(resample(p, around / 28)), round = 4 * Math.PI * area(hull) / around ** 2;
	if (strict && sharp > 70) return;
	return signed >= (strict ? 290 : 250) && signed <= (strict ? 470 : 900) && signed / total > (strict ? .82 : .7) && round > (strict ? .45 : .36) ? hull : undefined;
}

/** A stroke drawn with the button down. */
export function read(path: Pt[]): Shape {
	const long = length(path);
	if (long < 5) return { kind: "tap" };
	const p = resample(path, Math.max(4, long / 80));
	const hull = p.length > 7 ? loop(p, false) : undefined;
	if (hull) return { kind: "loop", hull };
	const s = swings(p);
	if (s.turns >= 3 && long > s.range * 2.6) return { kind: "scribble" };
	// Thin overall, even if it went out and partly back: that's someone finding the right amount.
	const { left, right, top, bottom, width, height } = bounds(p), major = Math.max(width, height);
	if (major >= 30 && Math.min(width, height) <= Math.min(34, Math.max(8, major * .09))) return width > height ? { kind: "line", dir: "h", at: (top + bottom) / 2 } : { kind: "line", dir: "v", at: (left + right) / 2 };
	return { kind: "box" };
}

/** A shape made without the button, while talking. Strict on purpose: ordinary travel must never look like one. */
export function readAir(trail: Pt[]): { shape: Shape; from: number } | undefined {
	const now = trail.at(-1);
	if (!now) return;
	for (let i = trail.length - 6, long = 0, last = now, k = trail.length - 2; k >= 0; k--) {
		long += dist(trail[k], last); last = trail[k];
		// A stop on the way means travel, not a shape.
		if (now.t - trail[k].t > 2600 || trail[k + 1].t - trail[k].t > 160) break;
		if (k > i || long < 220 || now.t - trail[k].t < 280 || dist(trail[k], now) > long / Math.PI * .3) continue;
		const part = trail.slice(k), hull = loop(resample(part, Math.max(5, long / 60)), true);
		if (hull && flowing(part)) return { shape: { kind: "loop", hull }, from: k };
	}
	let k = trail.length - 1;
	while (k > 0 && now.t - trail[k - 1].t < 1600) k--;
	const part = trail.slice(k), long = length(part);
	if (part.length > 12 && long > 300) {
		const s = swings(resample(part, 5));
		if (s.turns >= 5 && s.range > 45 && s.range < 520 && long > s.range * 4.2) return { shape: { kind: "scribble" }, from: k };
	}
}
/** Sideways or up-and-down distance as a size change: 100px is about a third more, and it reverses exactly. */
export const factor = (px: number) => Math.exp(px / 340);
export const percent = (px: number) => { const p = Math.round((factor(px) - 1) * 100); return `${p >= 0 ? "+" : "−"}${Math.abs(p)}%`; };
