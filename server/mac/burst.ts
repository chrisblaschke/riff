// A burst as it's asked for, in rows and notes, turned into the plain list of clicks and drags that the Mac plays (mac/Sources/Control/Burst.swift).
import type { Step } from "./plan.ts";

const number = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const pair = (p: unknown, least: number): p is [number, number] => Array.isArray(p) && p.length === 2 && p.every(n => number(n) && n >= least);

/** Undefined for anything that isn't a burst, a reason when it can't be played, or the step the Mac takes. */
export function expand(s: Step): Step | string | undefined {
	if (s.act !== "burst") return;
	const { rows, notes, repeat, hits: given, taps, ...rest } = s;
	if (taps !== undefined) {
		if (!Array.isArray(taps) || !taps.length || !taps.every(t => typeof t === "string" && t.trim())) return "taps is a list of keys, such as [\"a\",\"right*4\"]";
		const all = taps.flatMap((t: string) => { const [, key, n] = /^(.+?)\*(\d{1,3})$/.exec(t) ?? [, t, "1"]; return Array<string>(+n!).fill(key!); });
		return all.length > 400 ? "that's more than 400 keys, so split it" : { ...rest, taps: all };
	}
	const { grid } = s, hits: number[][] = [];
	if (grid !== undefined && !pair(grid, 1)) return "grid is [columns,rows]";
	if ((rows || notes) && !grid) return "rows and notes need grid:[columns,rows]";
	if (rows !== undefined && (typeof rows !== "object" || !rows || Array.isArray(rows))) return 'rows is a pattern for each row, such as {"0":"x...x..."}';
	for (const [row, pattern] of Object.entries(rows ?? {})) {
		const cells = String(pattern).replace(/[\s|]/g, "");
		if (!/^\d+$/.test(row) || !/^[xX.=]+$/.test(cells)) return `row ${row} has something other than x (click), = (keep holding) and . (nothing)`;
		if (cells.length > grid[0]) return `row ${row} has ${cells.length} cells, but the grid has ${grid[0]} columns`;
		// A short pattern goes round until the row is full.
		const whole = Array.from({ length: grid[0] }, (_, c) => cells[c % cells.length]).join("");
		for (const m of whole.matchAll(/[xX]=*/g)) hits.push(m[0].length > 1 ? [m.index, +row, m.index + m[0].length - 1, +row] : [m.index, +row]);
	}
	if (notes !== undefined && !Array.isArray(notes)) return "notes is a list of [column,row,length]";
	if (given !== undefined && !Array.isArray(given)) return "hits is a list of [x,y]";
	for (const n of notes ?? []) {
		if (!Array.isArray(n) || n.length !== 3 || !n.every(number) || n[2] < 1) return "a note is [column,row,length]";
		hits.push(n[2] > 1 ? [n[0], n[1], n[0] + n[2] - 1, n[1]] : [n[0], n[1]]);
	}
	for (const h of given ?? []) {
		if (!Array.isArray(h) || ![2, 4].includes(h.length) || !h.every(number)) return "a hit is [x,y], or [x,y,x,y] to drag";
		hits.push(h);
	}
	if (repeat !== undefined && !pair(repeat, 1)) return "repeat is [times,columns between each]";
	const all = Array.from({ length: repeat?.[0] ?? 1 }, (_, n) => hits.map(h => h.map((v, i) => i % 2 ? v : v + n * (repeat?.[1] ?? 0)))).flat();
	return !all.length ? "it needs rows, notes, hits or taps" : all.length > 400 ? `that's ${all.length} clicks, and 400 is the most in one burst` : { ...rest, hits: all };
}

/** How long the Mac may take over these steps before something must be wrong. */
export const allowance = (steps: Step[]) => 25_000 + steps.reduce((ms, s) => ms + ((s.hits?.length ?? 0) + (s.taps?.length ?? 0)) * Math.max(200, 90_000 / (s.perMinute || 1e9)), 0);
