import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Keeps a test server away from the owner's own Riff: his conversation, threads, Mac and memory. Only the model login is shared. */
export function apart() {
	const dir = mkdtempSync(join(tmpdir(), "riff-test-"));
	return { RIFF_MAC_STATE: dir, RIFF_T3_TOKEN_PATH: join(dir, "t3.json"), T3_BIN: "/bin/false", RIFF_T3_PEERS: "", RIFF_MAC_HOST: "", RIFF_MEMORY: "", RIFF_OPEN: "0" };
}
