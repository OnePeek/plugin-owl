import { accessToken, endInstall } from "../cli/engine.js";
import { withLock } from "../cli/lock.js";
import { isProjectKey } from "../keystore/vault.js";
import { PATHS } from "../send/contract.js";
import { Api } from "../send/http.js";
const LOCK_WAIT_MS = 30_000;
const DEFAULT_WAIT_S = 60;
const HEX64 = /^[0-9a-f]{64}$/;
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v) => Number.isInteger(v) && v >= 0;
const dateOrNull = (v) => v === null || typeof v === "string";
/** The answer's shape (contract HeartbeatResponse); a malformed answer counts as no answer. */
export function parseAnswer(b) {
    if (!isObj(b) || !isProjectKey(b["project_key"]))
        return undefined;
    if (typeof b["server_time"] !== "string" || !Number.isFinite(Date.parse(b["server_time"])))
        return undefined;
    if (typeof b["server_date"] !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(b["server_date"]))
        return undefined;
    const { projects, acked_job_ids: acked } = b;
    if (!Array.isArray(projects) || !Array.isArray(acked) || !acked.every((x) => typeof x === "string" && HEX64.test(x)))
        return undefined;
    const okRow = (p) => isObj(p) &&
        typeof p["project_ref"] === "string" &&
        HEX64.test(p["project_ref"]) &&
        ["none", "covered", "gave_up"].includes(p["past"]) &&
        dateOrNull(p["last_daily_date"]) &&
        dateOrNull(p["last_hourly_at"]) &&
        isObj(p["jobs_today"]) &&
        isCount(p["jobs_today"]["daily"]) &&
        isCount(p["jobs_today"]["past"]) &&
        (p["label"] === undefined || typeof p["label"] === "string");
    if (!projects.every(okRow))
        return undefined;
    // LLD 4e cadence: an interval out of the contract's range counts as absent (the plug-in then uses 1800 s)
    const iv = b["insight_interval_seconds"];
    const { insight_interval_seconds: _, ...rest } = b;
    return { ...rest, ...(Number.isInteger(iv) && iv >= 300 && iv <= 86_400 ? { insight_interval_seconds: iv } : {}) };
}
const EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const SOURCES = new Set(["github_noreply", "github_public"]);
/** The answer of GET git-emails (contract GitEmails): at most 3 well-formed addresses; a malformed answer is none. */
export function parseGitEmails(b) {
    if (!isObj(b) || (b["github"] !== "connected" && b["github"] !== "not_connected") || !Array.isArray(b["emails"]))
        return undefined;
    const emails = b["emails"].flatMap((e) => (isObj(e) && typeof e["address"] === "string" && EMAIL.test(e["address"]) && SOURCES.has(e["source"]) ? [e["address"]] : []));
    return { github: b["github"], emails: [...new Set(emails)].slice(0, 3) };
}
const waitOf = (r) => (r.retryAfter ?? DEFAULT_WAIT_S) * 1000;
const ended = (r) => r.status === 403 && (r.reason === "key_revoked" || r.reason === "install_disconnected");
export class HttpServer {
    ctx;
    constructor(ctx) {
        this.ctx = ctx;
    }
    /** One DPoP-bound call with the stored token; a 401 refreshes once and repeats once. undefined: no token (signed out). */
    /** `forDisconnect`: a refresh 5xx/429 is offline, and no nonce is stored (a disconnect that cannot finish leaves the vault as it was). */
    async call(path, json, forDisconnect = false, method = "POST") {
        const transient = forDisconnect ? "throw" : undefined;
        const { ctx } = this;
        const v = ctx.vault();
        const signer = ctx.signer();
        if (!v.install || !signer)
            return undefined;
        const api = new Api(ctx.info.apiBase, signer, ctx.fetchImpl, v.dpop_nonce);
        try {
            let token = await accessToken(ctx, api, false, transient);
            if (!token)
                return undefined;
            const post = () => api.call(method, path, { token: token, ...(json === undefined ? {} : { json }) });
            let r = await post();
            if (r.status === 401) {
                token = await accessToken(ctx, api, true, transient);
                if (!token)
                    return undefined;
                r = await post();
            }
            if (api.nonce && !forDisconnect)
                ctx.saveVault({ ...ctx.vault(), dpop_nonce: api.nonce });
            return r;
        }
        catch {
            return "offline";
        }
    }
    async heartbeat(body) {
        const { ctx } = this;
        const done = await withLock(ctx.paths.lockFile, async () => {
            const id = ctx.vault().install?.install_id;
            if (!id)
                return { kind: "needs_signin" };
            const r = await this.call(PATHS.heartbeat(id), body);
            if (r === "offline")
                return { kind: "offline" };
            if (!r || r.status === 401)
                return { kind: "needs_signin" };
            if (r.status === 200) {
                const answer = parseAnswer(r.body);
                return answer ? { kind: "ok", answer } : { kind: "offline" };
            }
            if (r.status === 429)
                return { kind: "wait", retryAfterMs: waitOf(r) };
            if (ended(r)) {
                await endInstall(ctx, ctx.controls(), r.reason);
                return { kind: "disconnected" };
            }
            return { kind: "offline" }; // 5xx, or a 4xx the device cannot mend: the next tick tries again
        }, LOCK_WAIT_MS);
        return done.ok ? done.value : { kind: "offline" };
    }
    /** LLD 4e "Git email": the person's GitHub addresses, under the file lock. Addresses are never logged here. */
    async gitEmails() {
        const { ctx } = this;
        const done = await withLock(ctx.paths.lockFile, async () => {
            const id = ctx.vault().install?.install_id;
            if (!id)
                return { kind: "needs_signin" };
            const r = await this.call(PATHS.gitEmails(id), undefined, false, "GET");
            if (r === "offline")
                return { kind: "offline" };
            if (!r || r.status === 401)
                return { kind: "needs_signin" };
            if (r.status === 429)
                return { kind: "wait", retryAfterMs: waitOf(r) };
            const a = r.status === 200 ? parseGitEmails(r.body) : undefined;
            return a ? { kind: "ok", ...a } : { kind: "offline" };
        }, LOCK_WAIT_MS);
        return done.ok ? done.value : { kind: "offline" };
    }
    /** The signed disconnect call (empty body), under the file lock. A repeat is 204; an install the server already ended is done too. */
    async disconnect() {
        const done = await withLock(this.ctx.paths.lockFile, () => this.disconnectHeld(), LOCK_WAIT_MS);
        return !done.ok || done.value.kind === "refused" ? { kind: "offline" } : done.value; // the helper tries a refused one at the next tick
    }
    /**
     * The same call for a caller that holds the file lock already (/onepeek-owl:disconnect, LLD 4c). A refresh the server cannot
     * answer now (5xx, 429) is `offline` here, not a sign-out: the disconnect is tried again at the next start (F15).
     * `refused`: any other 4xx after the call was sent.
     */
    async disconnectHeld() {
        const id = this.ctx.vault().install?.install_id;
        if (!id)
            return { kind: "needs_signin" };
        const r = await this.call(PATHS.disconnect(id), undefined, true);
        if (r === "offline")
            return { kind: "offline" };
        if (!r || r.status === 401)
            return { kind: "needs_signin" };
        if (r.status === 204 || r.status === 200 || ended(r))
            return { kind: "done" };
        if (r.status === 429)
            return { kind: "wait", retryAfterMs: waitOf(r) };
        if (r.status >= 400 && r.status < 500)
            return { kind: "refused", status: r.status };
        return { kind: "offline" };
    }
}
