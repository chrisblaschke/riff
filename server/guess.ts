import { FRAME } from "./vad.ts";
export const PREROLL = 320 * 16, PAUSE = 200 * 16;

// Ask on a confident dip (often a phrase boundary). If it stays quiet, this
// request already contains all the speech. Never promote a cut-off prefix.
export function guess(p: number, quiet: number, at: number, start: number,
	last?: { final: boolean; upTo: number }, room = () => true, limit = 45_000 * 16) {
	const dip = quiet >= 2 * FRAME && p < .1 && (!last?.final || at - last.upTo >= 400 * 16);
	if (quiet >= PAUSE || (dip && room())) return "dip";
	if (at - start >= limit) return "limit";
	if (!quiet && at - (last?.upTo ?? start) >= 1500 * 16 && room()) return "partial";
}
