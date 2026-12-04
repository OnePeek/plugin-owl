// A fake OnePeek server behind `fetch`, enforcing the contract's checks in the contract's order (DPoP with nonce, owner and
// key binding, hash, signature, chain, consent, text rules). It records every request so tests can prove what went on the wire.
import { createHash } from "node:crypto";
import { checkText } from "../../src/clean/filter.js";
import { validateRecord } from "../../src/record/schema.js";
import { verifyEnvelope, type SignedRecord } from "../../src/sign/chain.js";
import { thumbprint, verifySig, type PublicJwk } from "../../src/sign/keys.js";
import type { FetchLike } from "../../src/send/http.js";

interface Seen {
  method: string;
  url: string;
  path: string;
  body: string;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): ReturnType<FetchLike> =>
  Promise.resolve({ status, headers: { get: (n: string) => headers[n] ?? headers[n.toLowerCase()] ?? null }, text: () => Promise.resolve(JSON.stringify(body)) });

const problem = (status: number, reason_code: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): ReturnType<FetchLike> => json(status, { status, reason_code, ...extra }, headers);

export class FakeServer {
  base = "https://api.test.onepeek";
  seen: Seen[] = [];
  accepted: SignedRecord[] = [];
  /** The person's stored summaries answer (given on the web page); the register answer carries it as summaries_consent. */
  consent = true;
  consentVersion = "insights-1";
  /** When true, registration answers 409 install_limit. */
  installLimit = false;
  /** What the register answer says: the version, or `null`, or (`undefined`) nothing: an older server. */
  registerVersion: string | null | undefined = this.consentVersion;
  revoked = false;
  paused = false;
  /** When set, the next POST /records fails with this status and reason (once); `network` makes fetch throw instead. */
  failNext: { status: number; reason?: string; index?: number; expected_seq?: number; retryAfter?: number; network?: boolean; afterStore?: boolean; field_codes?: { path: string; code: string }[] } | undefined;
  /** Every device status report body, in order (POST /installs/{id}/status). */
  statusReports: unknown[] = [];
  /** When set, every status report is refused with this status (and Retry-After), until cleared. */
  statusFail: { status: number; reason?: string; retryAfter?: number } | undefined;
  /** Schema 4 dedupe (contract step 5a): job_id -> record_hash of the stored report. */
  jobs = new Map<string, string>();
  /** Every heartbeat body, in order (POST /installs/{id}/heartbeat). */
  heartbeats: unknown[] = [];
  /** When set, every heartbeat is refused with this status (and Retry-After), until cleared. */
  heartbeatFail: { status: number; reason?: string; retryAfter?: number } | undefined;
  /** The heartbeat answer's project key and coverage rows. */
  projectKey = "k".repeat(43);
  coverage: { project_ref: string; past: "none" | "covered" | "gave_up"; last_daily_date: string | null; last_hourly_at: string | null; jobs_today: { daily: number; past: number } }[] = [];
  /** Set by POST /installs/{id}/disconnect; then every device call but /disconnect is 403 install_disconnected. */
  disconnected = false;
  disconnects = 0;
  /** Every refresh token presented to /token, in order (a replay shows up as a duplicate). */
  refreshPresented: string[] = [];
  installJwk: PublicJwk | undefined;
  installId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  installBody: Record<string, unknown> | undefined;
  /** The token reply's account_email (contract optional); undefined leaves it out. */
  accountEmail: string | undefined = "me@example.test";
  /** The server's clock (the test clock in makeEnv) and the install limits it enforces (contract step 4). */
  /** The opaque account id of the install answer; undefined: an older server. */
  accountRef: string | undefined = "account-1";
  now: () => number = () => Date.now();
  maxAgeDays = 7;
  maxClockAheadSeconds = 600;
  private nonce = "nonce-1";
  private refreshLive = new Set<string>();
  private tokens = new Map<string, string>(); // access token -> jkt
  private counter = 0;
  private keyJkt: string | undefined;

  get allBodies(): string {
    return this.seen.map((s) => s.body).join("\n");
  }
  get hosts(): Set<string> {
    return new Set(this.seen.map((s) => new URL(s.url).host));
  }

  fetch: FetchLike = async (url, init) => {
    const u = new URL(url);
    const body = init.body ?? "";
    this.seen.push({ method: init.method, url, path: u.pathname, body });
    const proof = init.headers["DPoP"];
    const dp = proof ? this.checkProof(proof, init.method, url) : undefined;
    if (!dp) return problem(401, "dpop_invalid");
    if (dp === "need_nonce") return json(400, { error: "use_dpop_nonce" }, { "DPoP-Nonce": this.nonce });
    if (u.pathname === "/api/v1/oauth/token") return this.token(body, dp.jkt);
    if (u.pathname === "/api/v1/oauth/revoke") return json(200, {});
    const auth = init.headers["Authorization"] ?? "";
    const at = auth.startsWith("DPoP ") ? auth.slice(5) : "";
    if (!this.tokens.has(at) || this.tokens.get(at) !== dp.jkt) return problem(401, "invalid_token");
    if (dp.ath !== createHash("sha256").update(at).digest("base64url")) return problem(401, "dpop_invalid");
    if (init.method === "POST" && u.pathname === `/api/v1/connectors/ai-plugin/installs/${this.installId}/disconnect`) return this.disconnect(body);
    // a new connect registers a new install (this fake reuses the id): only the ended install is refused
    if (u.pathname === "/api/v1/connectors/ai-plugin/installs") return this.register(body, dp.jkt);
    if (this.disconnected) return problem(403, "install_disconnected");
    if (u.pathname === "/api/v1/connectors/ai-plugin/records") return this.records(body);
    if (init.method === "POST" && u.pathname === `/api/v1/connectors/ai-plugin/installs/${this.installId}/status`) return this.status(body);
    if (init.method === "POST" && u.pathname === `/api/v1/connectors/ai-plugin/installs/${this.installId}/heartbeat`) return this.heartbeat(body);
    return problem(404, "not_found");
  };

  /** When set, /disconnect is answered with this status (`network`: fetch throws) until cleared (LLD 4c). */
  disconnectFail: { status: number; reason?: string; network?: boolean } | undefined;

  private checkProof(p: string, method: string, url: string): "need_nonce" | { jkt: string; ath?: string } | undefined {
    const [h, pl, sg] = p.split(".");
    if (!h || !pl || !sg) return undefined;
    const header = JSON.parse(Buffer.from(h, "base64url").toString()) as { typ: string; alg: string; jwk: PublicJwk };
    const payload = JSON.parse(Buffer.from(pl, "base64url").toString()) as { htm: string; htu: string; iat: number; nonce?: string; ath?: string; jti: string };
    if (header.typ !== "dpop+jwt" || !["ES256", "EdDSA"].includes(header.alg)) return undefined;
    if (!verifySig(header.jwk, Buffer.from(`${h}.${pl}`, "ascii"), Buffer.from(sg, "base64url"))) return undefined;
    if (payload.htm !== method || payload.htu !== url.split("?")[0]) return undefined;
    if (payload.nonce !== this.nonce) return "need_nonce";
    return { jkt: thumbprint(header.jwk), ...(payload.ath ? { ath: payload.ath } : {}) };
  }

  private token(body: string, jkt: string): ReturnType<FetchLike> {
    const f = new URLSearchParams(body);
    if (f.get("grant_type") === "authorization_code") {
      if (f.get("code") !== "CODE") return json(400, { error: "invalid_grant" });
    } else if (f.get("grant_type") === "refresh_token") {
      const r = f.get("refresh_token") ?? "";
      this.refreshPresented.push(r);
      if (!this.refreshLive.has(r)) {
        this.refreshLive.clear(); // replayed refresh: the whole family dies (AIP-H2.2)
        return json(400, { error: "invalid_grant" });
      }
      this.refreshLive.delete(r);
    } else return json(400, { error: "unsupported_grant_type" });
    const at = `AT-${++this.counter}`;
    const rt = `RT-${this.counter}`;
    this.tokens.set(at, jkt);
    this.refreshLive.add(rt);
    this.keyJkt = jkt;
    return json(200, { access_token: at, token_type: "DPoP", expires_in: 600, refresh_token: rt, scope: "worklog.capture", audience: "api", ...(this.accountEmail !== undefined ? { account_email: this.accountEmail } : {}) });
  }

  private register(body: string, jkt: string): ReturnType<FetchLike> {
    const b = JSON.parse(body) as { public_key: PublicJwk } & Record<string, unknown>;
    if (thumbprint(b.public_key) !== jkt) return problem(403, "key_mismatch");
    const need = ["public_key", "key_alg", "key_store", "tool", "tool_version", "os", "plugin_version", "plugin_build_sha256", "device_name"];
    for (const k of need) if (b[k] === undefined) return problem(422, "schema_invalid");
    this.installJwk = b.public_key;
    this.installBody = b;
    this.disconnected = false;
    if (this.installLimit) return problem(409, "install_limit");
    return json(201, { install_id: this.installId, project_key: this.projectKey, ...(this.accountRef === undefined ? {} : { account_ref: this.accountRef }), summaries_consent: this.consent, insights_consent: this.consent, ...(this.registerVersion === undefined ? {} : { insights_consent_version: this.registerVersion }), key_id: jkt, key_expires_at: "2027-11-26T00:00:00Z", state: "active", env: "prod", audience: "onepeek-ai-plugin", genesis_prev_hash: "0".repeat(64), key_store: b["key_store"], key_store_verified: false, limits: { max_body_bytes: 65536, max_records_per_request: 50, max_records_per_person_per_day: 2000, hold_seconds: 120, max_record_age_days: this.maxAgeDays, max_clock_ahead_seconds: this.maxClockAheadSeconds }, server_time: new Date().toISOString() });
  }

  private status(body: string): ReturnType<FetchLike> {
    const f = this.statusFail;
    if (f) return problem(f.status, f.reason ?? "unavailable", {}, f.retryAfter ? { "Retry-After": String(f.retryAfter) } : {});
    this.statusReports.push(JSON.parse(body));
    return Promise.resolve({ status: 204, headers: { get: () => null }, text: () => Promise.resolve("") });
  }

  private heartbeat(body: string): ReturnType<FetchLike> {
    const f = this.heartbeatFail;
    if (f) return problem(f.status, f.reason ?? "unavailable", {}, f.retryAfter ? { "Retry-After": String(f.retryAfter) } : {});
    this.heartbeats.push(JSON.parse(body));
    const now = new Date(this.now());
    return json(200, { project_key: this.projectKey, server_time: now.toISOString(), server_date: now.toISOString().slice(0, 10), projects: this.coverage, acked_job_ids: [...this.jobs.keys()] });
  }

  /** Empty body; 204, also when repeated. */
  private disconnect(body: string): ReturnType<FetchLike> {
    const f = this.disconnectFail;
    if (f?.network) return Promise.reject(new TypeError("fetch failed"));
    if (f) return problem(f.status, f.reason ?? "unavailable");
    if (body !== "") return problem(422, "schema_invalid");
    this.disconnected = true;
    this.disconnects += 1;
    return Promise.resolve({ status: 204, headers: { get: () => null }, text: () => Promise.resolve("") });
  }

  private records(body: string): ReturnType<FetchLike> {
    if (body.length > 65536) return problem(413, "body_too_large");
    if (this.failNext && !this.failNext.afterStore) {
      const f = this.failNext;
      this.failNext = undefined;
      if (f.network) throw new TypeError("fetch failed");
      return problem(f.status, f.reason ?? "unavailable", { ...(f.index !== undefined ? { failed_index: f.index } : {}), ...(f.field_codes ? { field_codes: f.field_codes } : {}), ...(f.expected_seq !== undefined ? { expected_seq: f.expected_seq } : {}) }, f.retryAfter ? { "Retry-After": String(f.retryAfter) } : {});
    }
    const recs = (JSON.parse(body) as { records: SignedRecord[] }).records;
    if (recs.length > 50) return problem(422, "batch_too_large");
    // the whole request is read first (step 2), then the install is looked up (step 3)
    for (let i = 0; i < recs.length; i++) if (validateRecord(recs[i]!.record).length > 0) return problem(422, "schema_invalid", { failed_index: i });
    if (recs.some((e) => e.record.install_id !== this.installId)) return problem(404, "not_found");
    if (this.revoked) return problem(403, "key_revoked");
    if (this.paused) return problem(403, "install_paused");
    let last = this.accepted[this.accepted.length - 1];
    const fresh: SignedRecord[] = [];
    const receiptOf = (e: SignedRecord) => ({ install_id: this.installId, record_hash: e.record_hash, seq: e.record.seq, server_time: new Date().toISOString(), server_sig: "sig", receipt_key_id: "k1" });
    for (let i = 0; i < recs.length; i++) {
      const e = recs[i] as SignedRecord;
      if (!this.installJwk || !verifyEnvelope(e, this.installJwk)) return problem(422, "bad_signature", { failed_index: i });
      // step 4 comes before the server looks what it holds: also a stored record can be refused as too old
      const created = Date.parse(e.record.created_at_device);
      if (created > this.now() + this.maxClockAheadSeconds * 1000) return problem(422, "clock_ahead", { failed_index: i });
      if (created < this.now() - this.maxAgeDays * 86_400_000) return problem(422, "record_too_old", { failed_index: i });
      // contract step 5: a record_hash already stored gets its ORIGINAL receipt, no new write
      if (this.accepted.some((a) => a.record_hash === e.record_hash)) continue;
      const r = e.record;
      if (r.schema !== "worklog_record.v3" && r.schema !== "worklog_record.v4") return problem(422, "schema_retired", { failed_index: i });
      const expected_seq = (last?.record.seq ?? 0) + 1;
      // step 5a: another report of this job is stored; nothing of the request is, and the duplicate takes no seq
      if (r.schema === "worklog_record.v4" && r.job_id !== undefined && this.jobs.has(r.job_id)) return problem(409, "job_already_recorded", { failed_index: i, expected_seq });
      if (e.record.seq < expected_seq) return problem(409, "seq_conflict", { failed_index: i, expected_seq });
      if (e.record.seq !== expected_seq) return problem(409, "seq_gap", { failed_index: i, expected_seq });
      if (e.record.prev_hash !== (last?.record_hash ?? "0".repeat(64))) return problem(409, "prev_hash_mismatch", { failed_index: i, expected_seq });
      if (r.consent_version !== undefined && (!this.consent || r.consent_version !== this.consentVersion)) return problem(422, "no_insights_consent", { failed_index: i });
      const hits = [...(r.items ?? []).flatMap((x, n) => (checkText(x.text).length > 0 ? [`items/${n}`] : [])), ...(r.skills ?? []).flatMap((x, n) => (checkText(x).length > 0 ? [`skills/${n}`] : []))];
      if (hits.length > 0) return problem(422, "content_held", { failed_index: i, field_codes: hits.map((h) => ({ path: `/records/${i}/record/${h}`, code: "refused_text" })) });
      last = e;
      fresh.push(e);
    }
    const receipts = recs.map(receiptOf);
    this.accepted.push(...fresh);
    for (const e of fresh) if (e.record.schema === "worklog_record.v4" && e.record.job_id !== undefined) this.jobs.set(e.record.job_id, e.record_hash);
    if (this.failNext?.afterStore) {
      // the server stored the records but the answer never arrived (a network error after the write)
      this.failNext = undefined;
      throw new TypeError("fetch failed");
    }
    return json(200, { receipts, controls: { state: this.paused ? "paused" : "active", summaries_consent: this.consent, insights_consent: this.consent, insights_consent_version: this.consentVersion, key_expires_at: "2027-11-26T00:00:00Z", build_status: "current" }, server_time: new Date().toISOString() });
  }
}
