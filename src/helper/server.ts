// The helper's Server port over HTTP (LLD section 4c "Heartbeat", contract HeartbeatRequest/HeartbeatResponse): the
// heartbeat and the device disconnect call, DPoP-bound like every device call, under the file lock (the token may be
// refreshed, and only one refresher runs at a time). Device 4xx table: 401 refresh once then needs_signin; 429 waits
// Retry-After; 403 key_revoked or install_disconnected ends the install here; anything else is tried at the next tick.
// The body is state and counts only, plus a label the person set; the answer's project key goes to the vault, never back.
import type { Ctx } from "../cli/ctx.js";
import { accessToken, endInstall } from "../cli/engine.js";
import { withLock } from "../cli/lock.js";
import { isProjectKey } from "../keystore/vault.js";
import { PATHS } from "../send/contract.js";
import { Api, type Reply } from "../send/http.js";
import type { HeartbeatAnswer, HeartbeatBody, HeartbeatEnd, Server } from "./ports.js";

const LOCK_WAIT_MS = 30_000;
const DEFAULT_WAIT_S = 60;
const HEX64 = /^[0-9a-f]{64}$/;


/** How the disconnect call ended. `done` also when the server already had it disconnected (204 on repeat, or 403). */
export type DisconnectEnd = { kind: "done" } | { kind: "wait"; retryAfterMs: number } | { kind: "offline" } | { kind: "needs_signin" };
/** disconnectHeld adds `refused`: a 4xx the device cannot mend, after the call was sent. */
export type HeldDisconnectEnd = DisconnectEnd | { kind: "refused"; status: number };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): boolean => Number.isInteger(v) && (v as number) >= 0;
const dateOrNull = (v: unknown): boolean => v === null || typeof v === "string";

/** The answer's shape (contract HeartbeatResponse); a malformed answer counts as no answer. */
export function parseAnswer(b: unknown): HeartbeatAnswer | undefined {
  if (!isObj(b) || !isProjectKey(b["project_key"])) return undefined;
  if (typeof b["server_time"] !== "string" || !Number.isFinite(Date.parse(b["server_time"]))) return undefined;
  if (typeof b["server_date"] !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(b["server_date"])) return undefined;
  const { projects, acked_job_ids: acked } = b;
  if (!Array.isArray(projects) || !Array.isArray(acked) || !acked.every((x) => typeof x === "string" && HEX64.test(x))) return undefined;
  const okRow = (p: unknown): boolean =>
    isObj(p) &&
    typeof p["project_ref"] === "string" &&
    HEX64.test(p["project_ref"]) &&
    ["none", "covered", "gave_up"].includes(p["past"] as string) &&
    dateOrNull(p["last_daily_date"]) &&
    dateOrNull(p["last_hourly_at"]) &&
    isObj(p["jobs_today"]) &&
    isCount(p["jobs_today"]["daily"]) &&
    isCount(p["jobs_today"]["past"]) &&
    (p["label"] === undefined || typeof p["label"] === "string");
  if (!projects.every(okRow)) return undefined;
  return b as unknown as HeartbeatAnswer;
}

const waitOf = (r: Reply): number => (r.retryAfter ?? DEFAULT_WAIT_S) * 1000;
const ended = (r: Reply): r is Reply & { reason: "key_revoked" | "install_disconnected" } => r.status === 403 && (r.reason === "key_revoked" || r.reason === "install_disconnected");

export class HttpServer implements Server {
  constructor(private readonly ctx: Ctx) {}

  /** One DPoP-bound call with the stored token; a 401 refreshes once and repeats once. undefined: no token (signed out). */
  /** `forDisconnect`: a refresh 5xx/429 is offline, and no nonce is stored (a disconnect that cannot finish leaves the vault as it was). */
  private async call(path: string, json: unknown, forDisconnect = false): Promise<Reply | undefined | "offline"> {
    const transient = forDisconnect ? "throw" : undefined;
    const { ctx } = this;
    const v = ctx.vault();
    const signer = ctx.signer();
    if (!v.install || !signer) return undefined;
    const api = new Api(ctx.info.apiBase, signer, ctx.fetchImpl, v.dpop_nonce);
    try {
      let token = await accessToken(ctx, api, false, transient);
      if (!token) return undefined;
      const post = (): Promise<Reply> => api.call("POST", path, { token: token!, ...(json === undefined ? {} : { json }) });
      let r = await post();
      if (r.status === 401) {
        token = await accessToken(ctx, api, true, transient);
        if (!token) return undefined;
        r = await post();
      }
      if (api.nonce && !forDisconnect) ctx.saveVault({ ...ctx.vault(), dpop_nonce: api.nonce });
      return r;
    } catch {
      return "offline";
    }
  }

  async heartbeat(body: HeartbeatBody): Promise<HeartbeatEnd> {
    const { ctx } = this;
    const done = await withLock(ctx.paths.lockFile, async (): Promise<HeartbeatEnd> => {
      const id = ctx.vault().install?.install_id;
      if (!id) return { kind: "needs_signin" };
      const r = await this.call(PATHS.heartbeat(id), body);
      if (r === "offline") return { kind: "offline" };
      if (!r || r.status === 401) return { kind: "needs_signin" };
      if (r.status === 200) {
        const answer = parseAnswer(r.body);
        return answer ? { kind: "ok", answer } : { kind: "offline" };
      }
      if (r.status === 429) return { kind: "wait", retryAfterMs: waitOf(r) };
      if (ended(r)) {
        await endInstall(ctx, ctx.controls(), r.reason);
        return { kind: "disconnected" };
      }
      return { kind: "offline" }; // 5xx, or a 4xx the device cannot mend: the next tick tries again
    }, LOCK_WAIT_MS);
    return done.ok ? done.value : { kind: "offline" };
  }

  /** The signed disconnect call (empty body), under the file lock. A repeat is 204; an install the server already ended is done too. */
  async disconnect(): Promise<DisconnectEnd> {
    const done = await withLock(this.ctx.paths.lockFile, () => this.disconnectHeld(), LOCK_WAIT_MS);
    return !done.ok || done.value.kind === "refused" ? { kind: "offline" } : done.value; // the helper tries a refused one at the next tick
  }

  /**
   * The same call for a caller that holds the file lock already (/onepeek-owl:disconnect, LLD 4c). A refresh the server cannot
   * answer now (5xx, 429) is `offline` here, not a sign-out: the disconnect is tried again at the next start (F15).
   * `refused`: any other 4xx after the call was sent.
   */
  async disconnectHeld(): Promise<HeldDisconnectEnd> {
    const id = this.ctx.vault().install?.install_id;
    if (!id) return { kind: "needs_signin" };
    const r = await this.call(PATHS.disconnect(id), undefined, true);
    if (r === "offline") return { kind: "offline" };
    if (!r || r.status === 401) return { kind: "needs_signin" };
    if (r.status === 204 || r.status === 200 || ended(r)) return { kind: "done" };
    if (r.status === 429) return { kind: "wait", retryAfterMs: waitOf(r) };
    if (r.status >= 400 && r.status < 500) return { kind: "refused", status: r.status };
    return { kind: "offline" };
  }
}
