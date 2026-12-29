// T3 Code access for Riff: OAuth sign-in as an "outside agent" plus a
// minimal MCP (streamable HTTP) client. No dependencies.
//
// Sign-in follows docs/user/outside-agents.md of T3 Code: register a public
// client, PKCE authorize, approve with a one-time pairing code minted by the
// host's own `t3 auth pairing create`, exchange the code for a 30-day token.
// A token that stops working before its expiry was revoked by the user in
// Settings -> Connections; we then stop instead of silently signing back in.

import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";

import { homedir } from "node:os";

const home = homedir();
export const config: T3Config = {
  base: "http://127.0.0.1:3774",
  t3Bin: process.env.T3_BIN ?? home + "/.local/share/t3code/current/t3",
  t3Home: process.env.T3_HOME ?? home + "/.t3pi",
  tokenPath: process.env.RIFF_T3_TOKEN_PATH ?? home + "/.local/state/riff/t3.json",
  // T3 requires this to send into the user's existing full-access threads.
  access: "full-access",
};

const run = promisify(execFile);

export interface T3Config {
  base: string; // e.g. http://127.0.0.1:3774
  t3Bin: string; // path to the t3 CLI
  t3Home: string; // --base-dir of the running server
  tokenPath: string;
  access: "read-only" | "approval-required" | "auto-accept-edits" | "auto" | "full-access";
}

interface StoredToken {
  base: string;
  clientId: string;
  accessToken: string;
  expiresAt: string;
  access: string;
  revoked?: boolean;
}

/** Stops waiting for something the moment `signal` ends, whether or not that can be stopped itself. */
export function unless<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  const stop = Promise.withResolvers<never>(), end = () => stop.reject(signal.reason);
  if (signal.aborted) end(); else signal.addEventListener("abort", end, { once: true });
  return Promise.race([p, stop.promise]).finally(() => signal.removeEventListener("abort", end));
}

export class T3RevokedError extends Error {}

const b64url = (buf: Buffer) => buf.toString("base64url");

async function mintPairingCode(cfg: T3Config): Promise<string> {
  const { stdout } = await run(cfg.t3Bin, [
    "auth", "pairing", "create",
    "--base-dir", cfg.t3Home,
    "--ttl", "5m",
    "--label", "Riff sign-in",
    // T3 only lets a code carrying the standard scope set grant more than
    // read-only; the resulting MCP session is still capped by `access`.
    "--json",
  ], { timeout: 60_000 });
  const parsed = JSON.parse(stdout) as { credential?: string };
  if (!parsed.credential) throw new Error("t3 auth pairing create returned no credential");
  return parsed.credential;
}

/** Full OAuth sign-in. Returns and stores a fresh token. */
export async function login(cfg: T3Config): Promise<StoredToken> {
  const redirectUri = "http://127.0.0.1:8812/oauth/callback"; // never actually hit
  const reg = await fetch(`${cfg.base}/oauth/mcp/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Riff (voice design)",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code"],
      token_endpoint_auth_method: "none",
    }),
  });
  if (!reg.ok) throw new Error(`register failed: ${reg.status}`);
  const { client_id: clientId } = (await reg.json()) as { client_id: string };

  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const authorization = {
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: b64url(randomBytes(12)),
    resource: `${cfg.base}/mcp`,
  };
  const code = await mintPairingCode(cfg);
  const decision = await fetch(`${cfg.base}/oauth/mcp/decision`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ authorization, decision: { _tag: "pairing-code", access: cfg.access, code } }),
  });
  const decided = (await decision.json()) as { redirectTo?: string; message?: string };
  if (!decision.ok || !decided.redirectTo) {
    throw new Error(`approval failed: ${decision.status} ${decided.message ?? ""}`);
  }
  const authCode = new URL(decided.redirectTo).searchParams.get("code");
  if (!authCode) throw new Error("approval returned no authorization code");

  const tok = await fetch(`${cfg.base}/oauth/mcp/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: authCode,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
      resource: `${cfg.base}/mcp`,
    }),
  });
  if (!tok.ok) throw new Error(`token exchange failed: ${tok.status}`);
  const t = (await tok.json()) as { access_token: string; expires_in: number };
  const stored: StoredToken = {
    base: cfg.base,
    clientId,
    accessToken: t.access_token,
    expiresAt: new Date(Date.now() + t.expires_in * 1000).toISOString(),
    access: cfg.access,
  };
  await mkdir(dirname(cfg.tokenPath), { recursive: true, mode: 0o700 });
  await writeFile(cfg.tokenPath, JSON.stringify(stored, null, 2), { mode: 0o600 });
  return stored;
}

async function loadToken(cfg: T3Config): Promise<StoredToken | undefined> {
  try {
    const t = JSON.parse(await readFile(cfg.tokenPath, "utf8")) as StoredToken;
    return t.base === cfg.base ? t : undefined;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    return undefined;
  }
}

/** Minimal MCP client over streamable HTTP. */
export class T3 {
  private token?: StoredToken;
  private revoked = false;
  private rejectedToken?: string;
  private sessionId?: string;
  private nextId = 1;
  private cfg: T3Config;
  constructor(cfg: T3Config = config) {
    this.cfg = cfg;
  }

  async ensureToken(): Promise<void> {
    if (!this.revoked && this.token && Date.parse(this.token.expiresAt) > Date.now()) return;
    const stored = await loadToken(this.cfg);
    if (stored?.revoked || this.revoked && (!stored || stored.accessToken === this.rejectedToken)) {
      this.revoked = true;
      this.rejectedToken ??= stored?.accessToken;
      throw new T3RevokedError("Riff's T3 sign-in is revoked; run `bun server/t3/mcp.ts login` explicitly.");
    }
    // Only an explicitly replaced token can release a running client's latch.
    this.revoked = false;
    // Use even near-expiry tokens: renewing before trying them could undo a
    // revocation. Only natural expiry (or first setup) permits automatic login.
    this.token = stored && Date.parse(stored.expiresAt) > Date.now() ? stored : await login(this.cfg);
  }

  private async post(body: unknown, signal?: AbortSignal): Promise<{ status: number; json?: any; headers: Headers }> {
    await this.ensureToken();
    const token = this.token!;
    const res = await fetch(`${this.cfg.base}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token.accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
      },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
    });
    if (res.status === 401) await this.handleUnauthorized(token);
    const text = await res.text();
    let json: any;
    const type = res.headers.get("content-type") ?? "";
    if (type.includes("text/event-stream")) {
      // Take the last `data:` payload that carries a JSON-RPC response.
      for (const line of text.split("\n")) {
        if (!line.startsWith("data:")) continue;
        try {
          const msg = JSON.parse(line.slice(5).trim());
          if ("result" in msg || "error" in msg) json = msg;
        } catch { /* keep scanning */ }
      }
    } else if (text) {
      try { json = JSON.parse(text); } catch { json = undefined; }
    }
    return { status: res.status, json, headers: res.headers };
  }

  private init?: Promise<void>;
  private async initialize(): Promise<void> {
    this.init ??= this.start().finally(() => { this.init = undefined; });
    return this.init;
  }

  private async start(): Promise<void> {
    this.sessionId = undefined;
    const r = await this.post({
      jsonrpc: "2.0", id: this.nextId++, method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "Riff", version: "0.1.0" },
      },
    });
    if (r.status >= 400 || r.json?.error) {
      throw new Error(`MCP initialize failed: ${r.status} ${JSON.stringify(r.json?.error ?? "")}`);
    }
    this.sessionId = r.headers.get("mcp-session-id") ?? undefined;
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  private async handleUnauthorized(t: StoredToken): Promise<never> {
    const stored = await loadToken(this.cfg);
    if (this.token?.accessToken !== t.accessToken || stored && stored.accessToken !== t.accessToken) {
      if (this.token?.accessToken === t.accessToken) {
        // The replacement is on disk, but this client is still using the
        // rejected credential. Reload it before allowing callers to retry.
        this.token = undefined;
        this.sessionId = undefined;
        await this.ensureToken();
      }
      throw new Error("T3 rejected an older sign-in; a replacement is already installed. Retry the request.");
    }
    this.token = undefined;
    this.sessionId = undefined;
    if (t && Date.parse(t.expiresAt) > Date.now()) {
      this.revoked = true;
      this.rejectedToken = t.accessToken;
      await writeFile(this.cfg.tokenPath, JSON.stringify({ ...t, revoked: true }, null, 2), { mode: 0o600 });
      throw new T3RevokedError(
        "T3 rejected Riff's sign-in before it expired (revoked in Settings -> Connections?). Run `bun server/t3/mcp.ts login` to sign in again.",
      );
    }
    throw new Error("T3 sign-in expired; will sign in again on the next call");
  }

  /** Upload just the display he pointed at. T3 owns the image, not a public URL or a file left on his Mac. */
  async screenshot(jpeg: string, signal: AbortSignal) {
    const body = Buffer.from(jpeg, "base64");
    const upload = { type: "image", name: "screen.jpg", mimeType: "image/jpeg", sizeBytes: body.length };
    const { attachmentId, relativeUrl } = await this.call("t3_attachment_prepare_upload", { upload });
    try {
      const url = new URL(relativeUrl, this.cfg.base);
      if (url.origin !== new URL(this.cfg.base).origin) throw new Error("Unexpected T3 upload host");
      const r = await fetch(url, { method: "POST", body, redirect: "error", headers: { "content-type": upload.mimeType },
        signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) });
      if (!r.ok) throw new Error("T3 couldn't take the screenshot.");
      signal.throwIfAborted();
      return { ...upload, id: attachmentId };
    } catch (e) {
      void this.call("t3_attachment_discard", { attachmentId }).catch(() => {});
      throw e;
    }
  }

  /** Call one MCP tool; returns structuredContent (or parsed text). `signal` ends this call only, never the sign-in others share. */
  async call<T = any>(name: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt++) {
      signal?.throwIfAborted();
      if (!this.sessionId || this.init) await unless(this.initialize(), signal);
      const r = await this.post({
        jsonrpc: "2.0", id: this.nextId++, method: "tools/call",
        params: { name, arguments: args },
      }, signal);
      if (r.status === 404 || r.status === 400 && /session/i.test(JSON.stringify(r.json ?? ""))) {
        this.sessionId = undefined; // session expired on the server; start a new one
        continue;
      }
      if (r.json?.error) throw new Error(`${name}: ${r.json.error.message ?? JSON.stringify(r.json.error)}`);
      const result = r.json?.result;
      if (!result) throw new Error(`${name}: empty response (${r.status})`);
      if (result.isError) {
        const msg = result.content?.map((c: any) => c.text).join(" ") ?? "tool error";
        throw new Error(`${name}: ${msg}`);
      }
      if (result.structuredContent) return result.structuredContent as T;
      const text = result.content?.find((c: any) => c.type === "text")?.text ?? "";
      try { return JSON.parse(text) as T; } catch { return text as T; }
    }
    throw new Error(`${name}: MCP session could not be re-established`);
  }
}

if (import.meta.main && process.argv[2] === "login") {
  await login(config);
  console.log("Signed Riff into T3 Code.");
}
