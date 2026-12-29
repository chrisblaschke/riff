import { readFile } from "node:fs/promises";
import type { Agents } from "./session.ts";

// The production Linux box has other local accounts. A loopback TCP peer
// isn't necessarily us; even a Tailscale-User-Login header can be forged by
// another account connecting directly. Only trust the owner or tailscaled.
export async function owner(req: Request, peerPort: number | undefined, serverPort: number, login: string) {
	const tail = req.headers.get("tailscale-user-login");
	if (tail && tail !== login) return false;
	if (!tail && (req.headers.has("x-forwarded-for") || !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.get("host") ?? ""))) return false;
	return peer(!!tail, peerPort, serverPort);
}
/** Who's at the other end: us, or tailscaled when it says who it's for. */
export async function peer(tail: boolean, peerPort: number | undefined, serverPort: number) {
	if (process.platform !== "linux") return true;
	if (!peerPort) return false;
	for (const table of ["tcp", "tcp6"]) {
		const rows = await readFile("/proc/net/" + table, "utf8").catch(() => "");
		for (const row of rows.split("\n")) {
			const cols = row.trim().split(/\s+/);
			if (cols[3] !== "01" || parseInt(cols[1].split(":")[1], 16) !== peerPort || parseInt(cols[2].split(":")[1], 16) !== serverPort) continue;
			return Number(cols[7]) === process.getuid!() || (tail && cols[7] === "0");
		}
	}
	return false;
}

export async function agentRequest(req: Request, sessions: Map<string, { clients: Set<unknown>; engine: Promise<{ agents: Agents }> }>) {
	// No browser entry point, even for pages on localhost. JSON + a custom
	// header also prevent form posts and simple cross-origin requests.
	if (req.method !== "POST" || req.headers.has("origin") || req.headers.has("sec-fetch-site") ||
		req.headers.get("x-riff-agent") !== "1" || req.headers.get("content-type") !== "application/json")
		return new Response("Use riff-agent", { status: 403 });
	const length = Number(req.headers.get("content-length"));
	if (!(length > 0 && length <= 128_000)) return new Response("Bad request size", { status: 413 });
	try {
		const m = await req.json() as any;
		const projects = [...sessions.keys()].filter(p => sessions.get(p)!.clients.size);
		if (m.action === "list") return Response.json({ projects });
		const name = m.project || (projects.length === 1 && projects[0]);
		if (!name || !projects.includes(name)) throw new Error("Choose an open project with --project. Run riff-agent list.");
		const { agents } = await sessions.get(name)!.engine;
		return Response.json(await agents.incoming(m, req.signal));
	} catch (e) {
		return Response.json({ error: (e as Error).message }, { status: 400 });
	}
}
