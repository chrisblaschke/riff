// Labels are untrusted data, not instructions or paths. Keep the prefix
// stable across focus changes; the Mac may refresh this list mid-session.
export type App = { name: string; running: boolean };
export function appList(value: unknown): App[] {
	const names = new Map<string, boolean>();
	if (Array.isArray(value)) for (const item of value) {
		const name = typeof item === "string" ? item : item?.name;
		if (typeof name !== "string" || !name.trim() || name.length > 160 || /[\p{C}\/]/u.test(name)) continue;
		names.set(name, item?.running === true || !!names.get(name));
		if (names.size === 1500) break;
	}
	return [...names].sort(([a], [b]) => a.localeCompare(b)).map(([name, running]) => ({ name, running }));
}
