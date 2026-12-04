// The helper's pipeline: checked draft or choice -> spool -> sign under the lock -> send. A draft of another install or account,
// without consent, or of a project that is off now is deleted, never sent.
import { existsSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { buildContent, buildGap, choiceContent, insightContent, isJobContent, type BuildMeta, type Content } from "../record/build.js";
import { validateRecord } from "../record/schema.js";
import { rulesSha256 } from "../rules.js";
import { GENESIS, signRecord, type SignedRecord } from "../sign/chain.js";
import { Api, NotNow, type Reply } from "../send/http.js";
import { keepReported } from "../jobs/reported.js";
import { ReviewWaitingStore } from "../helper/review.js";
import { PATHS } from "../send/contract.js";
import { BUILD_REASONS, refusedText, type Reason } from "../send/contract.js";
import type { Head, Item, Receipt } from "../spool/index.js";
import { wipeSpool } from "../state/migrate.js";
import { allChoices, choiceOf, folderOff, markChoiceSent, offNames, stopsFolder, unsentChoices, yesOf, type Choice } from "../project/choices.js";
import { Drafts, type DeleteReason } from "../insight/drafts.js";
import { binding, Box, boundTo, dropOpen, loadState, orderFiles, ordersWait, readOrder, readState, saveOrder, wipeAsk, writeBinding, type Mode, type Order } from "../state/store.js";
import type { Controls, Ctx } from "./ctx.js";
import { withLock } from "./lock.js";
import { isOff } from "../state/off.js";
import { join } from "node:path";
import { answeredBatch, BOX_EXPIRY_MS, endBatch, holds, openItems } from "../ask/items.js";
import { learnNames, readBlocklist } from "../clean/learned.js";
import { NO_V3_NAMES } from "../clean/v3.js";
import { ancestors, placesOf, projectOf } from "../project/key.js";
import { removeDir } from "../state/remove.js";
import type { Paths } from "../paths.js";
import type { Owner } from "../insight/types.js";
import { noteFailure, STEP_CODES } from "../status/history.js";
import { computeStatus, noteReported, noteReportFailed, reportDue } from "../status/report.js";

const BUSY_WAIT_MS = 5_000;
const BUSY_TRIES = 3;
const UPDATE_WAIT_MS = 3_600_000;
const AGE_DEFAULT_DAYS = 7;
const BATCH_BYTES = 60_000;
/** Refusals that come after the server looked whether it holds the record already. */
const AFTER_CHAIN: readonly (Reason | undefined)[] = ["content_held", "injection_screen", "no_insights_consent"];
const DAY_MS = 86_400_000;
const TOKEN_SLACK_MS = 60_000;
const MAX_BACKOFF_MS = 15 * 60_000;
/** A chat with a hook event this recent and no SessionEnd counts as open: the sender keeps retrying while one is. */
export const OPEN_CHAT_MS = 60 * 60_000;
/** One retrying sender at a time; a mark older than this was left by one that died. */
const RETRIER_STALE_MS = 20 * 60_000;

function meta(ctx: Ctx, seq: number, prev: string, createdIso: string, keyStore: "hardware" | "software", tv = "unknown"): BuildMeta {
  return { env: ctx.vault().install?.env === "local" || ctx.vault().install?.env === "preprod" ? (ctx.vault().install?.env as "local" | "preprod") : "prod", tool: ctx.tool, install_id: ctx.vault().install!.install_id, seq, prev_hash: prev, created_at_device: createdIso, key_store: keyStore, plugin_version: ctx.info.pluginVersion, plugin_build_sha256: ctx.buildSha256(), rules_sha256: rulesSha256(), tool_version: tv.slice(0, 32) };
}

export type SendOutcome = "idle" | "sent" | "wait" | "stopped";

function applyControls(ctx: Ctx, body: unknown): void {
  const c = (body as { controls?: { state?: string; build_status?: string; insights_consent?: unknown; insights_consent_version?: unknown } } | undefined)?.controls;
  if (!c) return;
  const cur = ctx.controls();
  if (c.state === "active" || c.state === "paused") cur.server_state = c.state;
  if (typeof c.build_status === "string") cur.build_status = c.build_status;
  ctx.saveControls(cur);
  if (c.state === "paused") dropOpen(ctx.paths.root); // a question that is open may no longer be answered
  setConsent(ctx, c.insights_consent === true, typeof c.insights_consent_version === "string" ? c.insights_consent_version : "");
}

/** The stored answer as the server last said it. A no, or a new version, deletes all that waits under the old one. */
function setConsent(ctx: Ctx, consent: boolean, consentVersion: string): void {
  const who = boundTo(ctx.paths);
  if (!who || who.installId !== ctx.vault().install?.install_id || (who.consent === consent && who.consentVersion === consentVersion)) return;
  if (who.consent) deleteBound(ctx, "consent_off");
  writeBinding(ctx.paths, { ...who, consent, consentVersion });
}

/** Deletes the waiting drafts of whoever is connected, before anything more is sent (under the file lock). */
function deleteBound(ctx: Ctx, reason: DeleteReason): void {
  const who = boundTo(ctx.paths);
  if (who) deleteLater(ctx, who, reason);
}

/** `hold`: not sent, and not deleted either, because what decides it cannot be read now. */
type Verdict = "go" | "hold" | "gone";

/** Schema 4: the keyed `project_ref` (hex 64) of each included project, to its folder. Only the helper can make them (it holds the project key and reads the origin). */
export type ProjectRefs = ReadonlyMap<string, string>;

/** What the helper's send brings that a send from a hook does not. */
export interface SendOptions {
  refs?: ProjectRefs;
}

/**
 * May this content still be sent by the connected install? The project's own choice decides, as it is right now. The choices
 * and the modes are read once for all that is asked of one judge, so what is sent and what is deleted rest on the same read.
 */
function judge(ctx: Ctx, box: Box | undefined, refs?: ProjectRefs): (it: Item) => Verdict {
  let seen: (ReturnType<typeof readChoices> & ReturnType<typeof loadState>) | undefined;
  return (it) => {
    if (!it.draft) return "go"; // a question about a lost receipt has no content
    const { content, choice, account_id, yes } = it.draft;
    if (!content || !box || it.boundTo !== box.who.installId || account_id !== box.who.accountId || content.consent_version !== box.who.consentVersion) return "gone";
    const job = isJobContent(content);
    // a job report names its project by the keyed ref: without the helper's refs it is not known which folder that is
    if (job && !refs) return "hold";
    const root = job ? refs!.get(content.project_ref) : undefined;
    if (job && root === undefined) return "gone"; // no included project has this ref now
    const { all, sure, state, bad } = (seen ??= { ...readChoices(box), ...loadState(ctx.paths.stateFile) });
    const c = all.find((x) => (choice ? x.key === choice.key : job ? x.path === root : x.ref === content.project_ref));
    if (!c) return sure ? "gone" : "hold";
    if (choice) return c.rev === choice.rev ? "go" : "gone";
    if (!c.included || yes !== yesOf(c)) return "gone";
    return bad ? "hold" : stopsFolder(state, c.path) ? "gone" : "go";
  };
}

const readChoices = (box: Box): { all: Choice[]; sure: boolean } => box.readAll<Choice>("choices");

/** Signed bytes without content: a gap entry or a question about a lost receipt. */
const isGap = (i: Item): boolean => i.signed?.record.kind === "held" || i.signed?.record.kind === "expired";

/** Signed in with a yes, but the key to the choices cannot be read now: nothing is sent, and nothing of this person is lost. */
const keyUnreadable = (ctx: Ctx): boolean => !Box.open(ctx.paths) && binding(ctx.paths) !== undefined;

/** Deletes what may not be sent any more, also bytes a network error left signed. Unknown who is connected: nothing is touched. */
function dropStale(ctx: Ctx, refs?: ProjectRefs): void {
  const who = boundTo(ctx.paths);
  const install = ctx.vault().install?.install_id;
  if (!who || !install || who.installId !== install) return;
  const box = Box.open(ctx.paths);
  const blind = !box && who.consent; // one read of the binding said yes, so a read that failed deletes nothing
  const verdict = judge(ctx, box, refs);
  const waits = (i: Item): boolean => ctx.now() - i.created <= ageOf(ctx); // a damaged choice does not hold up the rest for ever
  const stale = (i: Item): boolean => {
    const v = verdict(i);
    return v === "gone" || (v === "hold" && !waits(i));
  };
  const others = (i: Item): boolean => i.boundTo !== who.installId || i.draft?.account_id !== who.accountId || i.draft.content?.consent_version !== who.consentVersion;
  const gone = (i: Item): boolean => (i.state === "pending" || i.state === "held" || (i.state === "signed" && !isGap(i))) && i.draft !== undefined && (others(i) || (!blind && stale(i)));
  ctx.spool.forget(new Set(ctx.spool.items().filter((i) => gone(i)).map((i) => i.id)));
}

/** A `held` gap for a refused choice: at most one a day, so it never uses up the day's gaps. A missing consent is no such refusal. */
function refusedToday(i: Item, now: number): boolean {
  const r = i.signed?.record;
  return r?.kind === "held" && r.reason_code !== "no_insights_consent" && r.reason_code !== "receipt_lost" && now - Date.parse(r.created_at_device) < DAY_MS;
}

const ageOf = (ctx: Ctx): number => (ctx.vault().install?.limits.max_record_age_days || AGE_DEFAULT_DAYS) * DAY_MS;

/** Waiting drafts and unreported choices go into the spool under their own id; then the draft is removed. A crash between repeats the id. */
async function intake(ctx: Ctx): Promise<boolean> {
  const box = Box.open(ctx.paths);
  const installId = ctx.vault().install?.install_id;
  if (!box || box.who.installId !== installId) {
    // signed in with insights on, yet the store cannot be opened or names another install: a failure, never silent (audit Major 3)
    const b = boundTo(ctx.paths);
    if (installId && b?.consent && !existsSync(ctx.paths.removingFile) && !existsSync(ctx.paths.disconnectedFile)) {
      const c = ctx.controls();
      noteFailure(c, b.installId !== installId ? "install_mismatch" : "store_unreadable", ctx.now());
      ctx.saveControls(c);
    }
    return true;
  }
  stepsWorked(ctx);
  const { accountId, consentVersion } = box.who;
  const age = ageOf(ctx);
  const owner = { installId, accountId };
  const known = new Set(ctx.spool.items().map((i) => i.id));
  const put = (id: string, createdAt: number, content: Content, more: { choice?: { key: string; rev: string }; yes?: string }): void => {
    if (known.has(id)) return;
    ctx.spool.append({ t: "pending", id, at: createdAt, install_id: installId, draft: { created_at_device: new Date(createdAt).toISOString(), account_id: accountId, content, ...more } });
  };
  for (const c of unsentChoices(box)) {
    const all = ctx.spool.items().filter((i) => i.id.startsWith(`choice:${c.rev}:`));
    const before = all.filter((i) => (i.boundTo ?? i.installId) === installId);
    if (all.some((i) => (i.state === "stored" && !i.lost?.gap) || (i.state === "sent" && i.signed?.record.kind === "project_choice"))) {
      markChoiceSent(box, c); // the server has it, also under an older consent version; the mark was cut off
      continue;
    }
    if (before.some((i) => i.maybe || (i.lost && (i.state === "lost" || i.state === "signed")))) continue; // the server is asked first
    if (before.some((i) => i.draft?.content?.consent_version === consentVersion && (i.state === "pending" || i.state === "held" || i.state === "signed"))) continue;
    if (before.some((i) => i.state === "sent" && refusedToday(i, ctx.now()))) continue;
    // it ended as a gap, so the server does not know it: it is told again, dated now if its own date is too old to be taken
    const id = (n: number): string => `choice:${c.rev}:${consentVersion}${n > 0 ? `:${n}` : ""}`;
    let n = 0;
    while (known.has(id(n))) n++;
    put(id(n), all.length > 0 && ctx.now() - c.at > age ? ctx.now() : c.at, choiceContent(c, consentVersion), { choice: { key: c.key, rev: c.rev } });
  }
  try {
    for (const d of await ctx.drafts.list(owner)) {
      put(d.id, d.createdAt, insightContent(d, consentVersion), d.yes === undefined ? {} : { yes: d.yes });
      // Owl's own copy for the daily run's "already reported" (LLD 4c); a copy that cannot be written only makes the daily repeat
      try {
        keepReported(box, d.id, d.projectId, Date.parse(d.window?.from ?? d.periodStart) || d.createdAt, d.items.map((i) => i.text), ctx.now());
      } catch {
        // the report itself goes on
      }
      await ctx.drafts.remove(owner, d.id);
    }
    return true;
  } catch {
    return false; // busy, or not readable now: what is already in the spool still goes
  }
}

/**
 * A DPoP-bound access token. Only ever called inside a send, under the file lock (AIP-D10, D12, H2.2): one refresher at a
 * time, and a helper that comes later reuses the stored token instead of presenting the (already rotated) refresh token.
 * `force` refreshes even when the stored token looks valid (after a 401 `invalid_token` or `dpop_invalid`).
 */
/** `transient: "throw"`: a refresh the server cannot answer now (5xx, 429) throws NotNow and changes nothing, instead of asking for a new sign-in. */
export async function accessToken(ctx: Ctx, api: Api, force = false, transient?: "throw"): Promise<string | undefined> {
  const v = ctx.vault();
  if (!force && v.access_token && (v.access_expires_at ?? 0) - TOKEN_SLACK_MS > ctx.now()) return v.access_token;
  if (!v.refresh_token) return undefined;
  const r = await api.call("POST", PATHS.token, { form: { grant_type: "refresh_token", refresh_token: v.refresh_token, client_id: "onepeek-worklog-plugin" } });
  const b = r.body as { access_token?: string; refresh_token?: string; expires_in?: number } | undefined;
  if (transient && (r.status >= 500 || r.status === 429)) throw new NotNow();
  if (r.status !== 200 || !b?.access_token || !b.refresh_token) {
    const c = ctx.controls();
    c.blocked = "reconnect";
    noteFailure(c, r.reason ?? r.oauthError ?? `http_${r.status}`, ctx.now());
    ctx.saveControls(c);
    const { access_token: _a, access_expires_at: _e, ...rest } = ctx.vault();
    ctx.saveVault(rest);
    return undefined;
  }
  const ttl = typeof b.expires_in === "number" && b.expires_in > 0 ? b.expires_in * 1000 : 600_000;
  // rotation: the old refresh token is dead the moment this returns, so the new one is stored before anything else happens
  ctx.saveVault({ ...ctx.vault(), refresh_token: b.refresh_token, access_token: b.access_token, access_expires_at: ctx.now() + ttl });
  return b.access_token;
}

/** A stop, however it came: what the person answered before it does not count after it. */
function voidOpen({ paths }: Ctx): void {
  try {
    dropOpen(paths.root);
    if (existsSync(paths.removingFile) || existsSync(paths.disconnectedFile)) wipeAsk(paths); // a disconnect runs: nothing new stays
  } catch {
    // nothing is sent now; the next run tries again
  }
}

/** Why sending must not start now (AIP-D12: nothing is signed while paused, off, blocked or waiting), or undefined. */
function gate(ctx: Ctx): SendOutcome | undefined {
  const ctl = ctx.controls();
  const local = readState(ctx.paths.stateFile);
  const stop = isOff(ctx.paths) || local.global !== "on" ? "idle" : ctl.blocked && ctl.blocked !== "reconnect" ? "stopped" : undefined;
  if (stop) {
    voidOpen(ctx);
    return stop;
  }
  if ((ctl.blocked_until ?? 0) > ctx.now() || (ctl.next_attempt_at ?? 0) > ctx.now()) return "wait";
  return undefined;
}

/**
 * One send (AIP-D12, §6.3): under the file lock, sign the drafts that are due, in order, extending the chain, and send them;
 * one install per request. No signed record outlives the send unsent, except after a network error, when the next send
 * retries the SAME bytes first (the server answers an already stored record_hash with its original receipt).
 */
export async function send(ctx: Ctx, opts: SendOptions = {}): Promise<SendOutcome> {
  const v = ctx.vault();
  if (!v.install || !ctx.signer()) return "idle";
  const early = gate(ctx);
  if (early) {
    // nothing is sent, but what must go is deleted also while Owl is paused, off, revoked or waiting
    await withLock(ctx.paths.lockFile, async () => {
      if (ordersWait(ctx.paths)) await purge(ctx);
      await sweepDrafts(ctx);
      dropStale(ctx, opts.refs);
    }, 0);
    return early;
  }
  const r = await withLock(ctx.paths.lockFile, () => sendLocked(ctx, opts.refs), 120_000);
  return r.ok ? r.value : "wait";
}

const headOf = (e: SignedRecord): Head => ({ seq: e.record.seq, record_hash: e.record_hash });

function byteFit(sz: number, bytes: number, n: number): boolean {
  return n === 0 || bytes + sz <= BATCH_BYTES;
}

async function sendLocked(ctx: Ctx, refs?: ProjectRefs): Promise<SendOutcome> {
  const early = gate(ctx); // re-read under the lock: a pause typed while this helper waited wins
  if (early) return early;
  const v = ctx.vault();
  const signer = ctx.signer();
  if (!v.install || !signer) return "idle";
  const install = v.install;
  const installId = install.install_id;
  const age = ageOf(ctx);
  const perRequest = Math.min(50, install.limits.max_records_per_request || 50);
  const api = new Api(ctx.info.apiBase, signer, ctx.fetchImpl, v.dpop_nonce);
  let token: string | undefined;
  let any = false;
  let resynced = false;
  wipeSpool(ctx.spool, true); // a helper of an open 0.1.0 session may have written since this one started
  if (!(await purge(ctx))) return "wait";
  await applyAnswers(ctx);
  await sweepDrafts(ctx);
  const busy = !(await intake(ctx));

  /** Signed here and never on the wire without an answer. Whatever else is signed, the server may hold. */
  const fresh = new Set<string>();
  const unsign = (it: Item, maybe = !fresh.has(it.id)): void => ctx.spool.append({ t: "unsigned", id: it.id, at: ctx.now(), ...(maybe ? { maybe } : {}) });
  /** No signed record waits unsent. The question about a lost receipt keeps its bytes: a second question at that seq could not be told from the lost record. */
  const unsignAll = (maybe?: boolean): void => {
    for (const it of ctx.spool.items()) if (it.state === "signed" && it.installId === installId && !it.lost) unsign(it, maybe);
  };
  const signedItem = (it: Item, env: SignedRecord, isFresh: boolean): Item => {
    ctx.spool.append({ t: "signed", id: it.id, at: ctx.now(), install_id: installId, env });
    if (isFresh) fresh.add(it.id);
    else fresh.delete(it.id);
    return { ...it, state: "signed", signed: env, installId };
  };

  /** The server has nothing from this seq on: what was signed or lost there is not stored, so the places are free. */
  const notStoredFrom = (seq: number): void => {
    for (const it of ctx.spool.items()) {
      if (it.installId !== installId) continue;
      if (it.state === "signed" && (it.lost?.seq ?? it.signed!.record.seq) >= seq) unsign(it, false);
      if (it.lost && (it.state === "lost" || it.state === "signed") && it.lost.seq >= seq) ctx.spool.append({ t: "dropped", id: it.id, at: ctx.now(), why: "not_stored" });
    }
  };

  for (let round = 0; round < 64; round++) {
    const now = gate(ctx);
    if (now || !(await purge(ctx))) {
      unsignAll();
      return any ? "sent" : (now ?? "wait");
    }
    dropStale(ctx, refs);
    if (keyUnreadable(ctx)) {
      unsignAll();
      return any ? "sent" : "wait";
    }
    const box = Box.open(ctx.paths);
    // bytes the server may hold keep their place; it is never used for other bytes
    for (const i of ctx.spool.items()) if (i.maybe && i.maybe.record.install_id === installId && i.boundTo === installId) signedItem(i, i.maybe, false);
    const items = ctx.spool.items();
    if (items.some((i) => i.maybe && i.maybe.record.install_id === installId)) return any ? "sent" : "wait"; // of another install, and it may not be deleted now
    // 1. signed bytes still unsent after a network error: retried first, unchanged, one unbroken run of them
    const signed = items.filter((i) => i.state === "signed" && i.installId === installId && (i.boundTo === installId || i.lost) && i.signed).sort((x, y) => x.signed!.record.seq - y.signed!.record.seq);
    // the first that may not go now and may not be deleted: nothing at its place or behind it is sent
    const verdict = judge(ctx, box, refs);
    const stuck = signed.find((i) => !isGap(i) && verdict(i) !== "go")?.signed!.record.seq ?? Infinity;
    // a question goes alone: what was signed behind it may extend another record at its place
    const run = signed.findIndex((i, n) => i.signed!.record.seq >= stuck || (n > 0 && (i.lost || signed[n - 1]!.lost || i.signed!.record.seq !== signed[n - 1]!.signed!.record.seq + 1)));
    let picked = run < 0 ? [...signed] : signed.slice(0, run);
    // a record may have been sent with its receipt lost: before its seq is used, a content-free entry at that seq asks
    // the server, which takes it (it had nothing there) or answers `seq_conflict` (it holds the lost record)
    const lost = items.filter((i) => i.state === "lost" && i.installId === installId && i.lost).sort((a, b) => a.lost!.seq - b.lost!.seq);
    const first = lost[0];
    const ask = first && first.lost!.seq < Math.min(stuck, picked[0]?.signed!.record.seq ?? Infinity) ? first : undefined;
    if (ask) picked = []; // places below the signed bytes are cleared up before those go
    else if (picked.length === 0 && stuck < Infinity) return any ? "sent" : "wait";
    let bytes = 2 + picked.reduce((n, i) => n + JSON.stringify(i.signed).length + 1, 0);
    // 2. drafts that are due: signed now, at send time, from the current head
    let head: Head | undefined = ctx.spool.head(installId);
    const ready = items.filter((it) => it.boundTo === installId && it.draft && (it.state === "pending" || it.state === "held") && verdict(it) === "go");
    if (picked.length === 0 && lost.length === 0 && ready.length === 0) {
      if (any) return "sent";
      return busy ? "wait" : "idle";
    }
    if (!token) {
      // before anything is signed; then everything is looked at again
      try {
        token = await accessToken(ctx, api);
      } catch {
        return offline(ctx, any);
      }
      if (token) continue;
      unsignAll();
      return "stopped";
    }
    if (ask) {
      const it = ask;
      const env = signRecord(buildGap(meta(ctx, it.lost!.seq, it.lost!.prev_hash, new Date(ctx.now()).toISOString(), install.key_store), "held", "receipt_lost"), signer);
      picked.push(signedItem(it, env, true));
    }
    const asking = picked.some((i) => i.lost);
    // nothing new while the place of a lost record is open, or while signed bytes wait behind it, or where the server holds more than the signed bytes
    const alone = asking || lost.length > 0 || picked.length < signed.length || (picked.length > 0 && head!.seq > picked[picked.length - 1]!.signed!.record.seq);
    for (const it of ready) {
      if (alone || picked.length >= perRequest || !it.draft) break;
      const seq = (head?.seq ?? 0) + 1;
      const m = meta(ctx, seq, head?.record_hash ?? GENESIS, it.draft.created_at_device, install.key_store);
      // a content-free gap entry is dated when it is signed: it passes the server's age and clock checks like any record
      const gm = { ...m, created_at_device: new Date(ctx.now()).toISOString() };
      let rec;
      if (it.state === "held") rec = buildGap(gm, "held", it.reason ?? "cleaner_hit");
      else if (ctx.now() - it.created > age) rec = buildGap(gm, "expired", "record_too_old"); // aged out: never the full record
      else rec = buildContent(m, it.draft.content);
      if (validateRecord(rec).length > 0) {
        ctx.spool.append({ t: "held", id: it.id, at: ctx.now(), reason: "schema_invalid" });
        rec = buildGap(gm, "held", "schema_invalid");
      }
      const env = signRecord(rec, signer);
      const sz = JSON.stringify(env).length + 1;
      if (!byteFit(sz, bytes, picked.length)) break;
      picked.push(signedItem(it, env, true));
      bytes += sz;
      head = headOf(env);
    }
    const c = ctx.controls();
    let reply: Reply;
    const may = (): boolean => {
      const now = judge(ctx, Box.open(ctx.paths), refs);
      return gate(ctx) === undefined && !ordersWait(ctx.paths) && !keyUnreadable(ctx) && picked.every((i) => isGap(i) || now(i) === "go");
    };
    const post = (): Promise<Reply> => api.call("POST", PATHS.records, { token: token!, json: { records: picked.map((i) => i.signed as SignedRecord) }, may });
    try {
      reply = await post();
      if (reply.status === 401 && (reply.reason === "invalid_token" || reply.reason === "dpop_invalid")) {
        token = await accessToken(ctx, api, true); // refresh once, retry once (§6.3)
        if (!token) {
          unsignAll();
          return "stopped";
        }
        reply = await post();
      }
    } catch (e) {
      if (e instanceof NotNow) {
        unsignAll(); // a No or a pause came first: the next round deletes or stops
        continue;
      }
      // network error: the signed bytes stay as they are and the next send retries them first (AIP-D12); back off
      return offline(ctx, any);
    }
    ctx.saveVault({ ...ctx.vault(), ...(api.nonce ? { dpop_nonce: api.nonce } : {}) });
    if (reply.status === 200) {
      const receipts = ((reply.body as { receipts?: Receipt[] } | undefined)?.receipts ?? []) as Receipt[];
      for (const it of picked) {
        const rc = receipts.find((x) => x.record_hash === it.signed!.record_hash);
        if (!rc) continue;
        ctx.spool.append({ t: "sent", id: it.id, at: ctx.now(), receipt: rc });
        if (it.draft?.choice && it.signed!.record.kind === "project_choice" && box) markChoiceSent(box, it.draft.choice);
      }
      // the server took the question at that seq, so it holds none of the lost records
      if (asking) notStoredFrom(picked[0]!.lost!.seq + 1);
      const bare = picked.some((it) => !receipts.some((x) => x.record_hash === it.signed!.record_hash));
      unsignAll(true); // what got no receipt may still be held there
      applyControls(ctx, reply.body);
      const cur = ctx.controls();
      delete cur.next_attempt_at;
      delete cur.blocked;
      delete cur.last_error;
      cur.failures = 0;
      cur.last_send_at = ctx.now();
      if (bare) cur.next_attempt_at = ctx.now() + backoff((cur.failures = 1));
      if (cur.server_state === "paused") cur.next_attempt_at = ctx.now() + 600_000; // paused from the web app: sign nothing more
      ctx.saveControls(cur);
      any = true;
      if (cur.server_state === "paused" || bare) return "sent";
      continue;
    }
    const why: Reason | undefined = reply.reason;
    noteFailure(c, why ?? `http_${reply.status}`, ctx.now());
    if (reply.status === 422) {
      // the server stored nothing: the record at failed_index will never be sent; a content-free `held` entry takes its seq
      const idx = (reply.body as { failed_index?: number } | undefined)?.failed_index;
      const at = typeof idx === "number" && idx >= 0 && idx < picked.length ? idx : 0;
      const target = picked[at]!;
      const rec = target.signed!.record;
      // the server looks at the text only after the chain (contract steps 5 and 6): only such a refusal says it does not hold it
      const heldThere = !fresh.has(target.id) && !target.lost && !AFTER_CHAIN.includes(why);
      if (heldThere) {
        for (const it of picked) if (fresh.has(it.id)) unsign(it);
        ctx.spool.forget(new Set([target.id])); // its place and hashes stay, and the server is asked
        if (BUILD_REASONS.includes(why)) c.next_attempt_at = ctx.now() + UPDATE_WAIT_MS;
        ctx.saveControls(c);
        if (BUILD_REASONS.includes(why)) return any ? "sent" : "stopped";
        continue;
      }
      if (target.lost && why === "record_too_old" && !fresh.has(target.id)) {
        // asked again, dated now; a fresh one is not asked twice. The server may hold this question, so its hash is kept too
        unsign(target);
        ctx.spool.append({ t: "lost", id: target.id, at: target.created, install_id: installId, ...target.lost, gap: true, others: [...(target.lost.others ?? []), target.signed!.record_hash] });
        ctx.saveControls(c);
        continue;
      }
      const report = rec.kind === "hourly" || rec.kind === "daily" || rec.kind === "past";
      if (rec.kind !== "insights" && rec.kind !== "project_choice" && rec.kind !== "withheld" && !report) {
        for (const it of picked) unsign(it);
        // Owl is too old or too new for the server: it tries again later, at the latest after an update
        if (BUILD_REASONS.includes(why)) c.next_attempt_at = ctx.now() + UPDATE_WAIT_MS;
        else c.blocked = "needs_reset"; // a gap entry itself was refused: stop, never loop
        ctx.saveControls(c);
        return any ? "sent" : "stopped";
      }
      for (const later of picked.slice(at)) unsign(later, false); // re-chained on the next round
      notStoredFrom(rec.seq + 1);
      const named = refusedText(reply.body);
      if ((why === "content_held" || why === "injection_screen") && !target.trimmed && (rec.kind === "insights" || (report && rec.outcome === "insights")) && named.items.length + named.skills.length > 0 && (rec.items ?? []).some((_, i) => !named.items.includes(i))) {
        ctx.spool.append({ t: "trimmed", id: target.id, at: ctx.now(), ...named }); // the rest is signed at the same seq, once (AIP-E4)
        ctx.saveControls(c);
        continue;
      }
      ctx.spool.append({ t: "held", id: target.id, at: ctx.now(), reason: why ?? "schema_invalid" });
      // asked again first: after a No or a pause nothing more is signed
      if (gate(ctx) === undefined && !ordersWait(ctx.paths) && judge(ctx, Box.open(ctx.paths), refs)(target) === "go") {
        const m = meta(ctx, rec.seq, rec.prev_hash, new Date(ctx.now()).toISOString(), rec.key_store); // dated when signed
        signedItem(target, signRecord(buildGap(m, "held", why ?? "schema_invalid"), signer), true);
      }
      ctx.saveControls(c);
      if (why === "no_insights_consent") setConsent(ctx, false, ""); // the next `controls` say it anew
      continue;
    }
    if (reply.status === 409 && why === "job_already_recorded") {
      // schema 4: the server holds another report of this job (or a daily window that overlaps it). Nothing of this request is
      // stored and the duplicate takes no seq: the job counts as acked, its draft goes, and what was behind it is signed again
      const idx = (reply.body as { failed_index?: number } | undefined)?.failed_index;
      const target = typeof idx === "number" && idx >= 0 && idx < picked.length ? picked[idx]! : undefined;
      const k = target?.signed?.record.kind;
      if (target && !target.lost && (k === "hourly" || k === "daily" || k === "past")) {
        for (const it of picked) unsign(it, it === target ? false : undefined);
        ctx.spool.append({ t: "dropped", id: target.id, at: ctx.now(), why: "job_already_recorded" });
        const expected = (reply.body as { expected_seq?: number } | undefined)?.expected_seq;
        if (typeof expected === "number") notStoredFrom(expected);
        ctx.saveControls(c);
        any = true;
        continue;
      }
    }
    if (reply.status === 409 && (why === "seq_gap" || why === "seq_conflict" || why === "prev_hash_mismatch")) {
      // UC-PLG-004: read expected_seq; when it is the seq after our last receipt, re-derive from there once; else the chain is lost
      const expected = (reply.body as { expected_seq?: number } | undefined)?.expected_seq;
      const asked = picked[0]!;
      if (asked.lost && typeof expected === "number" && expected > asked.lost.seq) {
        // every lost record before `expected` is stored there; nothing from it on is, also not what was signed behind it
        notStoredFrom(expected);
        for (const x of [asked, ...lost.filter((l) => l.id !== asked.id)]) if (x.lost!.seq < expected) ctx.spool.append({ t: "stored", id: x.id, at: ctx.now() });
        ctx.saveControls(c);
        any = true;
        continue;
      }
      const lastSent = Math.max(0, ...ctx.spool.items().filter((i) => i.receipt && i.installId === installId).map((i) => i.signed?.record.seq ?? i.receipt!.seq), ...ctx.spool.items().filter((i) => i.state === "stored" && i.installId === installId).map((i) => i.lost!.seq));
      // an answer about the chain: from `expected` on nothing is stored, and nothing of what was signed just now
      for (const it of ctx.spool.items()) if (it.state === "signed" && it.installId === installId && !it.lost) unsign(it, !fresh.has(it.id) && (typeof expected !== "number" || it.signed!.record.seq < expected));
      if (typeof expected === "number") notStoredFrom(expected);
      // the last place holds one of the questions asked there, not the lost record: the next hash is tried
      const last = why === "prev_hash_mismatch" ? ctx.spool.items().find((i) => i.state === "stored" && i.installId === installId && i.lost!.seq + 1 === expected) : undefined;
      const [record_hash, ...others] = last?.lost!.others ?? [];
      if (last && record_hash) {
        ctx.spool.append({ t: "lost", id: last.id, at: last.created, install_id: installId, ...last.lost!, record_hash, others });
        ctx.spool.append({ t: "stored", id: last.id, at: ctx.now() });
        ctx.saveControls(c);
        continue;
      }
      if (!resynced && typeof expected === "number" && expected === lastSent + 1 && picked[0]!.signed!.record.seq !== expected) {
        resynced = true;
        ctx.saveControls(c);
        continue;
      }
      c.blocked = "needs_reset";
      ctx.saveControls(c);
      return any ? "sent" : "stopped";
    }
    // every other server answer makes the records again at the next send (AIP-D12); a 5xx may come from in between
    unsignAll(reply.status >= 500 ? true : undefined);
    if (reply.status === 403 && (why === "key_revoked" || why === "install_disconnected" || why === "install_expired")) {
      // schema 4: a disconnected install deletes its unsent work as for a revoked key (LLD section 4c, delivery table)
      if (why === "install_expired") c.blocked = "expired";
      else await endInstall(ctx, c, why);
    } else if (reply.status === 403 && why === "install_paused") {
      dropOpen(ctx.paths.root);
      c.server_state = "paused";
      c.next_attempt_at = ctx.now() + 600_000;
    } else if (reply.status === 403 && why === "key_mismatch") c.blocked = "reconnect";
    else if (reply.status === 401 && why === "token_scope") c.blocked = "scope";
    else if (reply.status === 401 || reply.status === 404) c.blocked = "reconnect";
    else if (reply.status === 413 || reply.status === 415) c.blocked = "bug"; // §6.3: a bug; stop and show it in status
    else if (reply.status === 429) c.next_attempt_at = ctx.now() + (why === "daily_cap" || why === "gap_limit" ? untilMidnightUtc(ctx.now()) : (reply.retryAfter ?? 60) * 1000);
    else {
      c.failures = (c.failures ?? 0) + 1;
      c.next_attempt_at = ctx.now() + backoff(c.failures);
    }
    ctx.saveControls(c);
    return any ? "sent" : "stopped";
  }
  return any ? "sent" : "idle";
}

/**
 * The server says this install is gone (403 `key_revoked` or `install_disconnected`, from a send or a heartbeat): unsent
 * work is deleted as for a revoked key (LLD section 4c, delivery table) and nothing is sent again. Under the file lock.
 * `c` is saved here and may be saved again by the caller.
 */
export async function endInstall(ctx: Ctx, c: Controls, why: "key_revoked" | "install_disconnected"): Promise<void> {
  c.blocked = why === "install_disconnected" ? "disconnected" : "revoked";
  dropOpen(ctx.paths.root);
  deleteBound(ctx, "revoked"); // before `blocked` is saved: from then on no send comes here again
  ctx.spool.forget(new Set(ctx.spool.items().filter((i) => i.state === "pending" || i.state === "held" || (i.state === "signed" && !i.lost)).map((i) => i.id)));
  ctx.saveControls(c);
  await purge(ctx);
  Object.assign(c, { purge: ctx.controls().purge ?? [] });
}

function offline(ctx: Ctx, any: boolean): SendOutcome {
  const c = ctx.controls();
  c.failures = (c.failures ?? 0) + 1;
  c.next_attempt_at = ctx.now() + backoff(c.failures);
  noteFailure(c, "network", ctx.now());
  ctx.saveControls(c);
  return any ? "sent" : "wait";
}

/** 1, 2, 4, 8, then every 15 minutes (decision 624). */
export function backoff(failures: number): number {
  return Math.min(MAX_BACKOFF_MS, 60_000 * 2 ** Math.min(Math.max(failures, 1) - 1, 4));
}

function untilMidnightUtc(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now;
}

/** The sender's own steps worked: a step failure in the history is over. Written only when one is open. */
function stepsWorked(ctx: Ctx): void {
  const c = ctx.controls();
  if (!(c.history ?? []).some((f) => STEP_CODES.has(f.code) && f.at > (c.steps_ok_at ?? 0))) return;
  c.steps_ok_at = ctx.now();
  ctx.saveControls(c);
}

/**
 * The device status report (status/report.ts), under the file lock: the token may be refreshed. Posted when the state
 * changed and otherwise at most every 15 minutes. True when it was stored. Silent on any failure.
 */
export async function reportStatus(ctx: Ctx): Promise<boolean> {
  const now = ctx.now();
  const c = ctx.controls();
  const report = computeStatus(ctx.paths, c, now);
  if (!reportDue(ctx.paths, c, now, report)) return false;
  const v = ctx.vault();
  const signer = ctx.signer();
  if (!v.install || !signer) return false;
  const api = new Api(ctx.info.apiBase, signer, ctx.fetchImpl, v.dpop_nonce);
  try {
    let token = await accessToken(ctx, api);
    if (!token) return false;
    const post = (): Promise<Reply> => api.call("POST", PATHS.status(v.install!.install_id), { token: token!, json: report });
    let r = await post();
    if (r.status === 401 && (r.reason === "invalid_token" || r.reason === "dpop_invalid")) {
      token = await accessToken(ctx, api, true);
      if (!token) return false;
      r = await post();
    }
    ctx.saveVault({ ...ctx.vault(), ...(api.nonce ? { dpop_nonce: api.nonce } : {}) });
    if (r.status === 204 || r.status === 200) {
      noteReported(ctx.paths.root, report, now);
      return true;
    }
    noteReportFailed(ctx.paths.root, now, r.status === 429 ? (r.retryAfter ?? 60) * 1000 : r.status === 403 || r.status === 404 ? 15 * 60_000 : 0);
  } catch {
    noteReportFailed(ctx.paths.root, now, 0);
  }
  return false;
}

/** A chat is open: a hook event within the last hour and no SessionEnd. */
export function chatOpen(ctx: Ctx): boolean {
  const box = Box.open(ctx.paths);
  if (!box) return false;
  const now = ctx.now();
  return box.list("sessions").some((n) => {
    if (existsSync(box.path(`sessions/${n}/ended`))) return false;
    const seen = (rel: string): number => {
      try {
        return statSync(box.path(rel)).mtimeMs;
      } catch {
        return 0;
      }
    };
    return now - Math.max(seen(`sessions/${n}`), seen(`sessions/${n}/times`)) < OPEN_CHAT_MS;
  });
}

/** A failed send waits for its next try (not a block, a pause or the daily cap's midnight alone). */
const retryWaits = (c: ReturnType<Ctx["controls"]>): boolean => (c.failures ?? 0) > 0 && c.next_attempt_at !== undefined && !c.blocked;

/** Of many helpers, one retries: true for the one holding the mark. */
function holdRetrier(file: string, now: number): boolean {
  for (let i = 0; i < 2; i++) {
    try {
      writeFileSync(file, String(process.pid), { flag: "wx", mode: 0o600 });
      return true;
    } catch {
      try {
        if (now - statSync(file).mtimeMs < RETRIER_STALE_MS) return false;
        rmSync(file, { force: true });
      } catch {
        return false;
      }
    }
  }
  return false;
}

/**
 * One background run. Busy drafts are tried a few times; then the status is reported. While a chat is open and a send
 * failed, this run stays and tries again on the backoff (1, 2, 4, 8, then every 15 minutes); every hook also tries.
 */
export async function drain(ctx: Ctx, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
  const once = async (): Promise<void> => {
    for (let i = 0; i < BUSY_TRIES; i++) {
      try {
        const until = ctx.controls().next_attempt_at ?? 0;
        if ((await send(ctx)) !== "wait" || until > ctx.now() || (ctx.controls().next_attempt_at ?? 0) > ctx.now()) break;
      } catch {
        break; // never in the way: stay silent
      }
      await sleep(BUSY_WAIT_MS);
    }
    try {
      await withLock(ctx.paths.lockFile, () => reportStatus(ctx), 0);
    } catch {
      // the next hook tries again
    }
  };
  await once();
  if (!retryWaits(ctx.controls()) || !chatOpen(ctx)) return;
  const mark = join(ctx.paths.root, "retrier");
  if (!holdRetrier(mark, Date.now())) return; // real time: the mark is a file
  try {
    for (let round = 0; round < 200; round++) {
      const c = ctx.controls();
      if (!retryWaits(c) || !chatOpen(ctx)) return;
      await sleep(Math.min(MAX_BACKOFF_MS, Math.max(1_000, (c.next_attempt_at ?? 0) - ctx.now())));
      const t = new Date();
      utimesSync(mark, t, t);
      await once();
    }
  } catch {
    // silent
  } finally {
    rmSync(mark, { force: true });
  }
}

// Deleting what waits on this computer (LLD §7): pause, off, project off, a new connect and disconnect. Called after the new
// choice is written and with the file lock held.
export const NOT_DELETED = "Work that waits on this computer could not be deleted now. Nothing is sent before it is deleted; run the command again to try now.";

/** Written down first, so a crash or a busy list only delays it: the helper deletes it before anything more is sent. */
export function deleteLater(ctx: Ctx, owner: Owner, reason: DeleteReason): void {
  saveOrder(ctx.paths, { installId: owner.installId, accountId: owner.accountId, reason });
}

/** Carries out every order, under the file lock. False: something is busy or cannot be read, so nothing may be sent now. */
export async function purge(ctx: Ctx): Promise<boolean> {
  try {
    // an earlier build of this version kept them in the controls
    for (let next = ctx.controls().purge?.[0]; next; next = ctx.controls().purge?.[0]) {
      const { projectId, ...o } = next;
      await carryOut(ctx, projectId === undefined ? o : { ...o, projects: [projectId] });
      const { purge: all, ...c } = ctx.controls();
      ctx.saveControls(all && all.length > 1 ? { ...c, purge: all.slice(1) } : c);
    }
    for (const file of orderFiles(ctx.paths)) {
      const order = readOrder(file) ?? everything(ctx);
      if (!order) return false;
      await carryOut(ctx, order);
      rmSync(file); // last: until here every step may be repeated
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * The drafts under a Yes that no longer stands go, also without an order (a kill before it was saved). Under the file lock.
 * A choice that cannot be read now holds its drafts. Busy: the next run does it; nothing of it is sent.
 */
export async function sweepDrafts(ctx: Ctx): Promise<void> {
  const box = Box.open(ctx.paths);
  if (!box || box.who.installId !== ctx.vault().install?.install_id || !existsSync(join(ctx.drafts.dir, "drafts.enc"))) return;
  try {
    await ctx.drafts.change({ installId: box.who.installId, accountId: box.who.accountId }, (c) => {
      const { all, sure } = box.readAll<Choice>("choices"); // one read: what it could not see holds
      const keep = (d: { projectId: string; yes?: string }): boolean => {
        const x = all.find((y) => y.ref === d.projectId);
        return x ? x.included && (d.yes === undefined || d.yes === yesOf(x)) : !sure;
      };
      c.ready = c.ready.filter(keep);
      c.waiting = c.waiting.filter(keep);
    });
  } catch {
    // the next run
  }
}

/** A damaged order: all work of whoever is connected, the only work that could be sent. */
function everything(ctx: Ctx): Order | undefined {
  const who = boundTo(ctx.paths);
  return who && { installId: who.installId, accountId: who.accountId, reason: "off" };
}

async function carryOut(ctx: Ctx, o: Order): Promise<void> {
  forgetWork(ctx, o);
  if (!o.projects) return ctx.drafts.deleteAll(o, o.reason);
  for (const p of o.projects) await ctx.drafts.deleteAll(o, o.reason, p);
}

/** The owner's unsent work in the spool, not a project choice (a No must be told). */
function forgetWork(ctx: Ctx, o: Order): void {
  const work = ctx.spool.items().filter((i) => {
    const k = i.draft?.content?.kind;
    if ((i.state !== "pending" && i.state !== "held" && i.state !== "signed") || i.lost || !i.draft || (k !== "insights" && k !== "withheld" && !isJobContent(i.draft.content))) return false;
    if (o.reason === "consent_off" && i.state === "signed" && i.signed?.record.kind === "held") return false; // content-free: it tells the server of the refused one
    // a job report names its project by the keyed ref; the order names it by the choice's own ref, kept with the draft
    const project = isJobContent(i.draft.content) ? i.draft.project_id : i.draft.content.project_ref;
    return i.boundTo === o.installId && i.draft.account_id === o.accountId && (!o.projects || (project !== undefined && o.projects.includes(project)));
  });
  ctx.spool.forget(new Set(work.map((i) => i.id)));
}

/**
 * What the person's pause, off or (`on`) the end of one means for the work that waits now: the order to delete it, if any
 * work can be meant. `on` asks for it again, in case the first order was cut off or could not be saved.
 */
export function orderFor(paths: Paths, mode: Mode, cwd: string | undefined): Order | undefined {
  const who = boundTo(paths);
  if (!who) return undefined; // nobody is bound, so nothing can wait
  const owner = { installId: who.installId, accountId: who.accountId };
  const was = readState(paths.stateFile).global;
  const box = Box.open(paths);
  if (cwd === undefined) return mode === "on" && was === "on" ? undefined : { ...owner, reason: mode === "on" ? "off" : mode };
  const off = (p: string): boolean => folderOff(paths.stateFile, p);
  const places = placesOf(cwd);
  if (!box) return mode === "on" && !places.some(off) ? undefined : { ...owner, reason: "off" };
  const own = projectOf(cwd)?.key;
  // the folder's own project, and every project in the folder
  const hit = allChoices(box).filter((c) => c.key === own || ancestors(c.path).some((p) => places.includes(p)));
  if (hit.length === 0 || (mode === "on" && ![...places, ...hit.map((c) => c.path)].some(off))) return undefined;
  return { ...owner, reason: "project_off", projects: hit.map((c) => c.ref) };
}

/** The person paused or turned Owl off, everywhere or (`cwd`) in one folder. False: it could not all be deleted now. */
export async function deleteStopped(ctx: Ctx, cwd?: string): Promise<boolean> {
  const { global } = readState(ctx.paths.stateFile);
  const order = orderFor(ctx.paths, global === "paused" ? "paused" : "off", cwd);
  if (order) saveOrder(ctx.paths, order);
  return purge(ctx);
}

/** Disconnect, once the key is gone. Throws when the list is busy; then the owner stays known and the next run ends it. */
export async function deleteForDisconnect(paths: Paths): Promise<void> {
  const who = boundTo(paths);
  const dir = join(paths.root, "insight");
  if (who) await new Drafts(dir, () => Promise.reject(new Error("no key"))).deleteAll(who, "disconnected");
  wipeAsk(paths);
  removeDir(dir);
}

/**
 * The person's answers in the review box, once, under the file lock (decision 621): a Yes is sent with `asked: true`, a No
 * is one content-free `withheld` record. If anything the box was made under has changed, the answers are dropped and the
 * items count as No. Flagged items whose box is over (never drawn, closed with Esc or left unanswered past BOX_EXPIRY_MS, its chat ended, or a newer box) count as No.
 * A busy list leaves it all for the next run.
 */
export async function applyAnswers(ctx: Ctx): Promise<void> {
  const box = Box.open(ctx.paths);
  if (!box || box.who.installId !== ctx.vault().install?.install_id) return;
  const done = answeredBatch(box);
  if (done) {
    const { ground, answers } = done;
    // all of it is read again before the answers are applied
    const paused = (): boolean => isOff(ctx.paths) || readState(ctx.paths.stateFile).global !== "on" || ctx.controls().server_state === "paused";
    const good = (): boolean => !paused() && holds(box, ground);
    const c = choiceOf(box, ground.key);
    const off = offNames(box); // unknown: a left-out name could slip through, so nothing goes
    const valid = c && off && good();
    try {
      const names = valid ? { ...(await learnNames(c.path, readBlocklist(join(ctx.paths.policyDir, "blocklist.json")))), off } : undefined;
      const said = names && good() ? answers : answers.map((a) => ({ ...a, yes: false }));
      if (ground.origin === "background") await new ReviewWaitingStore(box, ctx.paths).settle(said, ctx.now()); // daily or past items: the helper writes the report
      else if ((await ctx.drafts.settle(box.who, said, ctx.now(), names ?? NO_V3_NAMES)) === "full") return;
    } catch {
      return;
    }
    endBatch(box);
  }
  const now = ctx.now();
  const open = openItems(box, now);
  try {
    await ctx.drafts.expire(box.who, (w) => !open.includes(w.id) && now - w.createdAt >= BOX_EXPIRY_MS, now);
  } catch {
    // the next run
  }
}
