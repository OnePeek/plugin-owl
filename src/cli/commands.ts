// The commands of AIP-B2. None takes insight text or numbers. The only values a command reads from the person are a
// scope flag (`--here`, meaning "this project"). The terminal asks nothing: the summaries answer is given on the web page (decision 198).
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { authorizeUrl, newPkce, randomPort, type Pkce } from "../auth/pkce.js";
import { firstBadSeq } from "../sign/chain.js";
import { createInstallSigner, thumbprint, type Signer } from "../sign/keys.js";
import { Api } from "../send/http.js";
import { CLIENT_ID, PATHS, SCOPE } from "../send/contract.js";
import { openBrowser, waitForCallback, type Callback, type Done, type DoneReason } from "../send/loopback.js";
import { recallHere, setHere } from "../project/choices.js";
import { placesOf } from "../project/key.js";
import { beginStart, boundTo, changeState, dropConnected, dropModes, dropOpen, dropOrders, endIfDisconnected, lacksRunFile, loadState, modeOf, ordersWait, projectKey, readJson, readState, REST, savedOn, savedState, saveOrder, stopAll, wipeAsk, writeBinding, noteConnected, type Mode, type Start } from "../state/store.js";
import { isOff } from "../state/off.js";
import { accessToken } from "./engine.js";
import { withLock } from "./lock.js";
import { deleteForDisconnect, deleteLater, NOT_DELETED, orderFor, purge } from "./engine.js";
import { keyAccount, type Ctx } from "./ctx.js";
import { readStored, type Exec } from "../keystore/os.js";
import { isProjectKey } from "../keystore/vault.js";
import { dropUnsent } from "../state/migrate.js";
import { dropJobs, removeDir } from "../state/remove.js";
import type { Paths } from "../paths.js";
import { platform as osPlatform } from "node:os";
import { DEFAULT_TOOL, TOOL_NAMES, type ToolId } from "../adapters/types.js";
import { computeStatus } from "../status/report.js";
import { readJobs, reportLines } from "../status/jobs.js";
import { allChoices, shownLabel } from "../project/choices.js";
import { Box } from "../state/store.js";

/** The label of a job's project for /onepeek-status; "a project" when this device does not know it (never a path). */
function reportLabel(paths: Paths): (ref: string) => string {
  let choices: ReturnType<typeof allChoices> = [];
  try {
    const box = Box.open(paths);
    if (box) choices = allChoices(box);
  } catch {
    // only the names are lost
  }
  return (ref) => {
    const c = choices.find((x) => x.ref === ref || (x as { project_ref?: string }).project_ref === ref);
    return c ? shownLabel(c) : "a project";
  };
}

/** A generic label from the OS and the tool only, `<OS> - <Tool>` (AIP-J1); the machine host name is never sent (rule E1). */
export function deviceLabel(os: string = osPlatform(), tool: ToolId = DEFAULT_TOOL): string {
  return `${os === "darwin" ? "macOS" : os === "win32" ? "Windows" : "Linux"} - ${TOOL_NAMES[tool]}`;
}

/**
 * The account email from the token reply (contract TokenResponse.account_email), shown only in this person's own terminal
 * and kept only in this device's vault; never part of a record. Anything that is not a plain email (control or escape
 * characters, spaces, over 254 characters) is not printed, so a server reply cannot write terminal escapes.
 */
export function shownEmail(v: unknown): string | undefined {
  return typeof v === "string" && v.length <= 254 && EMAIL_SHAPE.test(v) ? v : undefined;
}
const EMAIL_SHAPE = /^[A-Za-z0-9.!#$%&'*+=?^_{|}~-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,63}$/;

export const COMMANDS = ["setup", "connect", "status", "pause", "resume", "off", "on", "choices", "verify", "uninstall"] as const;
export type CommandName = (typeof COMMANDS)[number];

export interface Out {
  line(s: string): void;
}

/** How one tool's connect ended: what the terminal's one line and the done page say (UC-PLG-001 step 6). */
export interface ConnectResult {
  ok: boolean;
  tool: ToolId;
  /** The account email, only when it is a plain email (see shownEmail). */
  email?: string;
  /** Why it failed, in one plain phrase for the terminal line. */
  why?: string;
  /** True when the person pressed Cancel on the page. */
  cancelled?: boolean;
}

export interface ConnectOpts {
  reset?: boolean;
  /** Opens the sign-in page; false means no browser could be opened, so the URL is printed (the only extra line). */
  openUrl?: (u: string) => boolean | void | Promise<boolean | void>;
  port?: number;
  timeoutMs?: number;
  holdMs?: number;
  /** The tool setup connects after this one: the done page says the browser opens again for it. */
  next?: ToolId;
  /** The setup log: notes the terminal does not show (a registration that was dropped). */
  log?: (line: string) => void;
}

const WHY: Record<DoneReason, string> = {
  sign_in: "sign-in did not finish",
  registration: "OnePeek could not register this device",
  install_limit: "already connected on 3 computers",
  timeout: "the request timed out",
};

/** Opaque: only a plain, short value is taken. */
const ACCOUNT_REF = /^[A-Za-z0-9._:-]{1,128}$/;
const NO_ACCOUNT = "OnePeek did not say which account this is, so nothing was connected";

const ALREADY = "already connected (run connect with --reset to replace it)";
const ATTEMPT = /^[0-9a-f-]{36}$/;
const ASK = ".ask";
const ANSWER_EVERY_MS = 100;
/** 30 looks, 100 ms apart (looks, not clock time: a laptop that slept has not given the run time to answer). */
const ASK_LOOKS = 30;
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const ENDED = ".ended";
/** Why a run ended without an install, for a connect that waited for it: only one of our own fixed phrases is shown. */
const REASONS_SHOWN: readonly string[] = ["you cancelled in the browser", "sign-in timed out", "sign-in did not finish", "OnePeek could not register this device", "already connected on 3 computers", "the request timed out", "OnePeek did not say which account this is, so nothing was connected"];

function tellWaiting(paths: Paths, attempt: string, r: ConnectResult): void {
  if (r.ok || !r.why || !REASONS_SHOWN.includes(r.why)) return;
  try {
    if (readFileSync(paths.askedFile, "utf8") === attempt) writeFileSync(join(paths.connectingDir, `${attempt}${ENDED}`), r.why, { mode: 0o600 });
  } catch {
    // a disconnect removed the folder: the other connect says only that this one did not finish
  }
}

function endedWhy(paths: Paths, attempt: string): string | undefined {
  try {
    const why = readFileSync(join(paths.connectingDir, `${attempt}${ENDED}`), "utf8");
    return REASONS_SHOWN.includes(why) ? why : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A connect run that waits for the browser: one file named after its attempt, holding only its page's URL. Another connect
 * puts a question file next to it, and the run takes it away: only a live process whose own listener can still end in an
 * install does that, so a killed run, a reused pid or another program on its port never counts. Nothing touches the
 * loopback, so its one callback is never used up. Called with the lock held; `close` touches only this run's own files.
 */
function announce(paths: Paths, attempt: string, url: string, listen: () => Promise<Callback>): { waiting: Promise<Callback>; close: () => void } {
  const file = join(paths.connectingDir, attempt);
  removeDir(paths.connectingDir); // a dead run's, or the one --reset replaces
  mkdirSync(paths.connectingDir, { recursive: true, mode: 0o700 });
  writeFileSync(file, url, { mode: 0o600 });
  const asks = (): string[] => {
    try {
      return readdirSync(paths.connectingDir).filter((n) => n.startsWith(`${attempt}.`) && n.endsWith(ASK));
    } catch {
      return []; // a disconnect removed the folder
    }
  };
  let ended: Callback | undefined;
  const clear = (): void => {
    for (const n of asks()) rmSync(join(paths.connectingDir, n), { force: true });
  };
  const waiting = listen();
  const answering = setInterval(() => {
    if (ended?.expired()) close(); // the browser was sent to the timeout page: nothing is saved any more
    else if (existsSync(file)) clear();
  }, ANSWER_EVERY_MS);
  const onSignal = (sig: NodeJS.Signals): void => {
    close();
    process.kill(process.pid, sig);
  };
  const close = (): void => {
    clearInterval(answering);
    for (const s of SIGNALS) process.off(s, onSignal);
    rmSync(file, { force: true }); // first: a question taken away without its run's file is no answer
    clear();
  };
  for (const s of SIGNALS) process.once(s, onSignal);
  void waiting.then((cb) => {
    ended = cb;
    if (!cb.code) close(); // cancelled, timed out or never listened
  });
  return { waiting, close };
}
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** True when the run of this attempt is alive and can still end in an install (see announce). */
async function stillWaiting(paths: Paths, attempt: string): Promise<boolean> {
  const file = join(paths.connectingDir, attempt);
  if (!existsSync(file)) return false;
  const ask = join(paths.connectingDir, `${attempt}.${randomUUID()}${ASK}`);
  try {
    writeFileSync(ask, "", { flag: "wx", mode: 0o600 });
  } catch {
    return false; // the run or a disconnect removed the folder
  }
  try {
    for (let n = 0; n < ASK_LOOKS; n++) {
      await pause(ANSWER_EVERY_MS);
      if (!existsSync(file)) return false;
      if (!existsSync(ask)) return existsSync(file);
    }
    return false;
  } finally {
    rmSync(ask, { force: true });
  }
}

interface OpenPage {
  attempt: string;
  url: string;
}

/** The page of the run that holds the current attempt, when that run is proven alive. Called with the lock held. */
async function openPage(ctx: Ctx): Promise<OpenPage | undefined> {
  const { askedFile, connectingDir } = ctx.paths;
  try {
    const attempt = readFileSync(askedFile, "utf8");
    if (!ATTEMPT.test(attempt)) return undefined;
    const url = readFileSync(join(connectingDir, attempt), "utf8");
    // printed later: only a plain address of this build's own sign-in page, never terminal escapes
    if (!url.startsWith(`${ctx.info.apiBase}${PATHS.authorize}?`) || !/^[\x21-\x7e]+$/.test(url)) return undefined;
    return (await stillWaiting(ctx.paths, attempt)) ? { attempt, url } : undefined;
  } catch {
    return undefined; // no attempt, or no run waits
  }
}

/** Another connect's page is open: no second one. Waits until that run has ended and says how. */
async function joinOpenPage(ctx: Ctx, out: Out, page: OpenPage): Promise<ConnectResult> {
  out.line(`The connect page for ${TOOL_NAMES[ctx.tool]} is already open in your browser. If you closed it, open it again: ${page.url}`);
  while (await stillWaiting(ctx.paths, page.attempt)) await pause(300);
  const v = ctx.vault();
  if (!v.install) {
    // the run's file goes just before its reason is written
    let why = endedWhy(ctx.paths, page.attempt);
    for (let n = 0; n < 5 && why === undefined; n++) {
      await pause(ANSWER_EVERY_MS);
      why = endedWhy(ctx.paths, page.attempt);
    }
    return { ok: false, tool: ctx.tool, why: `${why ?? "the open page did not finish connecting"}; try /onepeek-connect again` };
  }
  const email = shownEmail(v.account_email);
  return { ok: true, tool: ctx.tool, ...(email ? { email } : {}) };
}

/**
 * Connects one tool (UC-PLG-001 steps 2 to 6). The terminal asks nothing (decision 198): the summaries answer is given on
 * the "Connect this device?" page and comes back as `summaries_consent` in the install registration answer. Prints nothing
 * itself except the URL when no browser can be opened or another connect's page is already open; the caller prints the one result line.
 */
export async function connect(ctx: Ctx, out: Out, o: ConnectOpts = {}): Promise<ConnectResult> {
  const tool = ctx.tool;
  const fail = (why: string): ConnectResult => ({ ok: false, tool, why });
  if (ctx.vault().install && !o.reset) return fail(ALREADY);
  const { signer, software } = await createInstallSigner();
  const pkce = newPkce();
  const port = o.port ?? randomPort();
  const url = authorizeUrl(ctx.info.apiBase, PATHS.authorize, { clientId: CLIENT_ID, scope: SCOPE, port, pkce, jkt: thumbprint(signer.publicJwk), deviceLabel: deviceLabel(osPlatform(), tool), tool });
  // The marker means "asked": however this run ends, the hook never opens the page by itself again (AIP-C3). It holds this
  // run's own id: a newer run replaces it (--reset, or this one is gone) and `uninstall` deletes it, and then this run may
  // no longer save anything. The lock is held until this run listens, so of two connects at once the second finds the first.
  const attempt = randomUUID();
  const begun = await withLock(ctx.paths.lockFile, async () => {
    if (!o.reset) {
      const page = await openPage(ctx);
      if (page) return { page };
      if (ctx.vault().install) return {}; // another connect has finished meanwhile
    }
    writeFileSync(ctx.paths.askedFile, attempt, { mode: 0o600 });
    return { run: announce(ctx.paths, attempt, url, () => waitForCallback(port, pkce.state, { webBase: ctx.info.webBase, tag: { tool, ...(o.next ? { next: o.next } : {}) }, ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}), ...(o.holdMs !== undefined ? { holdMs: o.holdMs } : {}) })) };
  }, 20_000);
  if (!begun.ok) return fail("the helper is busy; try again in a moment");
  if (begun.value.page) return joinOpenPage(ctx, out, begun.value.page);
  if (!begun.value.run) return fail(ALREADY);
  const { waiting, close } = begun.value.run;
  try {
    const r = await signIn(ctx, out, o, { attempt, signer, software, pkce, port, url, waiting });
    tellWaiting(ctx.paths, attempt, r); // before the run's own file goes
    return r;
  } finally {
    close();
  }
}

interface Started {
  attempt: string;
  signer: Signer;
  software: Awaited<ReturnType<typeof createInstallSigner>>["software"];
  pkce: Pkce;
  port: number;
  url: string;
  waiting: Promise<Callback>;
}

/** One run whose listener is up: opens its page, waits for the browser, then registers and saves the install. */
async function signIn(ctx: Ctx, out: Out, o: ConnectOpts, { attempt, signer, software, pkce, port, url, waiting }: Started): Promise<ConnectResult> {
  const tool = ctx.tool;
  const fail = (why: string, extra: Partial<ConnectResult> = {}): ConnectResult => ({ ok: false, tool, why, ...extra });
  const prior = ctx.vault().install?.install_id;
  const opened = await (o.openUrl ?? openBrowser)(url);
  if (opened === false) out.line(`Open this page in your browser to connect ${TOOL_NAMES[tool]}: ${url}`);
  const cb = await waiting;
  const page = (d: Done): void => cb.reply(d);
  const failed = (reason: DoneReason): ConnectResult => {
    page({ result: "failed", reason });
    return fail(cb.expired() ? WHY.timeout : WHY[reason]);
  };
  if (cb.error === "access_denied") {
    // the person pressed Cancel on the web page: a clear stop, no retry
    page({ result: "cancelled" });
    return fail("you cancelled in the browser", { cancelled: true });
  }
  if (cb.error === "timeout") return fail("sign-in timed out");
  if (!cb.code) return failed("sign_in");
  const api = new Api(ctx.info.apiBase, signer, ctx.fetchImpl);
  const tok = await api.call("POST", PATHS.token, { form: { grant_type: "authorization_code", code: cb.code, code_verifier: pkce.verifier, redirect_uri: `http://127.0.0.1:${port}/callback`, client_id: CLIENT_ID } });
  const tb = tok.body as { access_token?: string; refresh_token?: string; account_email?: string; expires_in?: number } | undefined;
  if (tok.status !== 200 || !tb?.access_token || !tb.refresh_token) return failed("sign_in");
  const email = shownEmail(tb.account_email);
  const body = {
    public_key: signer.publicJwk,
    key_alg: signer.alg,
    key_store: signer.keyStore,
    tool,
    tool_version: "unknown",
    os: osPlatform() === "darwin" ? "macos" : osPlatform() === "win32" ? "windows" : "linux",
    plugin_version: ctx.info.pluginVersion,
    plugin_build_sha256: ctx.buildSha256(),
    device_name: deviceLabel(osPlatform(), tool),
    ...(o.reset && prior ? { replaces_install_id: prior } : {}),
  };
  const reg = await api.call("POST", PATHS.installs, { token: tb.access_token, json: body });
  const rb = reg.body as { install_id?: string; project_key?: unknown; key_expires_at?: string; env?: string; genesis_prev_hash?: string; account_ref?: unknown; insights_consent?: unknown; insights_consent_version?: unknown; limits?: { hold_seconds: number; max_record_age_days: number; max_records_per_request: number; max_body_bytes: number } } | undefined;
  if (reg.status !== 201 || !rb?.install_id || !rb.limits || !rb.key_expires_at) return failed(reg.reason === "install_limit" ? "install_limit" : "registration");
  /**
   * The server registered the install but this device will not keep it (the hold cap ran out, or the helper was busy): its
   * sign-in is revoked with the token revoke route, so the install cannot send; the setup log says to remove the device on
   * the connector page (the plug-in's token cannot revoke an install).
   */
  const drop = async (why: string): Promise<void> => {
    const r = await api.call("POST", PATHS.revoke, { form: { token: tb.refresh_token as string, token_type_hint: "refresh_token", client_id: CLIENT_ID } }).catch(() => undefined);
    o.log?.(`${TOOL_NAMES[tool]}: install ${rb.install_id} was registered but not kept (${why}); its sign-in was ${r && r.status === 200 ? "revoked" : "not revoked (the revoke call failed)"}. Remove it under Devices on the connector page.`);
  };
  // the browser was already sent to the timed-out page: do not keep an install the person was told did not connect
  if (cb.expired()) {
    await drop(WHY.timeout);
    return fail(WHY.timeout);
  }
  const accountId = typeof rb.account_ref === "string" && ACCOUNT_REF.test(rb.account_ref) ? rb.account_ref : undefined;
  if (accountId === undefined) {
    await drop(NO_ACCOUNT);
    page({ result: "failed", reason: "registration" });
    return fail(NO_ACCOUNT);
  }
  if (!software) throw new Error("hardware keys need the platform helper");
  const ok = { install_id: rb.install_id, key_expires_at: rb.key_expires_at, limits: rb.limits };
  const saved = await withLock(ctx.paths.lockFile, async () => {
    // the cap is checked again here, after the lock wait: past it, nothing is saved; once claimed, the cap cannot fire
    if (!existsSync(ctx.paths.askedFile) || readFileSync(ctx.paths.askedFile, "utf8") !== attempt) return "stale";
    // and the key this run opened at its start must still be the stored one, or the vault could never be opened
    const key = await ctx.masterStore.read();
    if (key.kind !== "found" || !key.key.equals(ctx.master)) return "stale";
    if (!cb.claim()) return false;
    // nothing made under another install or account may ever be sent under this one; an account we cannot name counts as other
    const old = boundTo(ctx.paths);
    const other = email === undefined || (existsSync(ctx.paths.vaultFile) && ctx.vault().account_email !== email) || (old !== undefined && old.accountId !== accountId);
    const left = ctx.controls().purge ?? [];
    const paused = !other && ctx.vault().install !== undefined && lacksRunFile(ctx.paths); // signing in again lifts no pause
    if (old) deleteLater(ctx, old, other ? "other_account" : "disconnected"); // first: after a crash below, its owner may not be known any more
    dropUnsent(ctx.paths, ctx.spool, other);
    if (o.reset) ctx.spool.forget(new Set(["damaged"])); // a new chain starts: what was damaged before is no longer told
    const start = paused ? undefined : beginStart(ctx.paths); // before anything is saved; a stop from here on wins
    // quiet while the new install is saved; the same account keeps its choices
    if (other) {
      wipeAsk(ctx.paths);
      dropJobs(ctx.paths.root); // account switch: jobs and waiting items go, as for a disconnect
    }
    else if (old) writeBinding(ctx.paths, { ...old, consent: false });
    ctx.saveVault({
      install: { install_id: ok.install_id, alg: software.alg, private_pem: software.privatePem, key_store: signer.keyStore, key_expires_at: ok.key_expires_at, env: rb.env ?? "prod", genesis_prev_hash: rb.genesis_prev_hash ?? "0".repeat(64), limits: ok.limits },
      refresh_token: tb.refresh_token,
      access_token: tb.access_token,
      access_expires_at: ctx.now() + (typeof tb.expires_in === "number" && tb.expires_in > 0 ? tb.expires_in * 1000 : 600_000),
      ...(api.nonce ? { dpop_nonce: api.nonce } : {}),
      ...(email ? { account_email: email } : {}),
      // the person's project key (decision 679): kept only here, never logged, never sent back; a heartbeat may bring a new one
      ...(isProjectKey(rb.project_key) ? { project_key: rb.project_key } : {}),
    });
    ctx.saveControls(left.length > 0 ? { purge: left } : {});
    if (!(await purge(ctx))) out.line(NOT_DELETED);
    // no version from the server: nothing is asked or sent until it says one
    writeBinding(ctx.paths, { installId: ok.install_id, accountId, consent: rb.insights_consent === true, consentVersion: typeof rb.insights_consent_version === "string" ? rb.insights_consent_version : "" });
    rmSync(ctx.paths.disconnectedFile, { force: true });
    try {
      noteConnected(ctx.paths.root, email);
    } catch {
      // only the line is lost
    }
    try {
      if (savedOn(ctx.paths)) start?.finish();
      else start?.cancel(); // a saved pause or off: only a resume makes the file
    } catch {
      // told below
    }
    if (lacksRunFile(ctx.paths) || loadState(ctx.paths.stateFile).bad) out.line(PAUSED);
    return true;
  }, 20_000);
  if (saved.ok && saved.value === "stale") {
    await drop("a disconnect or a newer connect came in between");
    return failed("registration");
  }
  if (saved.ok && !saved.value) {
    await drop(WHY.timeout);
    return fail(WHY.timeout);
  }
  if (!saved.ok) {
    await drop("the helper was busy");
    return failed("registration");
  }
  page({ result: "connected" });
  return { ok: true, tool, ...(email ? { email } : {}) };
}

/** "A", "A and B", "A, B and C". */
function list(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The one terminal line (UC-PLG-001 step 6): `Connected as <email>. Logging is on for <tools>.`, a tool that failed named
 * with one plain reason in the same line.
 */
export function resultLine(rs: ConnectResult[]): string {
  const on = rs.filter((r) => r.ok);
  const off = rs.filter((r) => !r.ok).map((r) => `${TOOL_NAMES[r.tool]} (${r.why ?? "not connected"})`);
  if (rs.length === 0) return "No AI coding tool was found on this computer, so nothing was connected.";
  if (on.length === 0) return `Nothing was connected: ${list(off)}.`;
  const email = on.find((r) => r.email)?.email;
  const head = `${email ? `Connected as ${email}` : "Connected to your OnePeek account"}. Logging is on for ${list(on.map((r) => TOOL_NAMES[r.tool]))}`;
  return off.length ? `${head}; not connected: ${list(off)}.` : `${head}.`;
}

const BAD_MODES = "Owl's saved modes cannot be read, so it is paused everywhere and nothing is asked or sent.";
/** Pauses of single folders were lost with the damaged file. */
const STILL_STOPPED = "Owl's saved modes were damaged, so it no longer knows which folders you paused or turned off with --here. Every folder stays paused until you run /onepeek-resume --here in it.";
const PAUSED = "Owl is paused everywhere, so nothing is asked or sent. To start it, run /onepeek-resume.";

export const UNFINISHED = "The last disconnect did not finish. Run /onepeek-disconnect to finish it, or /onepeek-connect to connect.";

/** A command that needs a sign-in, typed before one: says so; makes no key and no file. Returns the exit code. */
export function notConnected(cmd: "status" | "pause" | "resume" | "on" | "off" | "choices" | "verify", paths: Paths, out: Out): number {
  if (cmd === "status") {
    out.line("Not connected: run /onepeek-connect.");
    out.line(`Capture: ${isOff(paths) ? "off (environment or flag file)" : savedState(paths.stateFile).global}.`);
    if (loadState(paths.stateFile).bad) out.line(`${BAD_MODES} After you connect, run /onepeek-resume.`);
    return 0;
  }
  if (cmd === "verify") {
    out.line("Not connected: nothing to verify.");
    return 0;
  }
  out.line("Not connected: nothing is recorded or sent, and nothing was changed. Run /onepeek-connect first; to turn everything off before that, set ONEPEEK_WORKLOG=off.");
  return 1;
}

export function status(ctx: Ctx, out: Out): void {
  const v = ctx.vault();
  const c = ctx.controls();
  const st = readState(ctx.paths.stateFile);
  const overrides = Object.keys(st.projects).filter((k) => k !== REST).length;
  const items = ctx.spool.items();
  const count = (s: string): number => items.filter((i) => i.state === s).length;
  out.line(v.install ? `Connected as ${shownEmail(v.account_email) ?? "your OnePeek account (the server did not name it)"}; install ${v.install.install_id}.` : "Not connected: run /onepeek-connect.");
  out.line(`Capture: ${isOff(ctx.paths) ? "off (environment or flag file)" : st.global}${overrides > 0 ? `, ${overrides} project override(s)` : ""}.`);
  if (v.install && lacksRunFile(ctx.paths)) out.line(PAUSED);
  if (loadState(ctx.paths.stateFile).bad) out.line(`${BAD_MODES} To repair them, run /onepeek-resume.`);
  else if (st.projects[REST]) out.line(STILL_STOPPED);
  const hint = ctx.adapter.hookFile?.trustHint;
  if (hint) out.line(`Hooks: ${hint}`);
  if (v.install) out.line(`Key: ${v.install.alg}, ${v.install.key_store}${ctx.keyStoreName === "user-file" ? ", secrets in a user-only file (no OS key store found)" : ""}, expires ${v.install.key_expires_at}.`);
  out.line(`Pending ${count("pending")}, sent ${count("sent")}, held ${count("held")}${items.some((i) => i.state === "held") ? ` (${[...new Set(items.filter((i) => i.state === "held").map((i) => i.reason))].join(", ")})` : ""}, aged out ${count("dropped")}.`);
  if (c.server_state === "paused") out.line("Paused from the web app: nothing is sent until you resume there.");
  if (c.blocked === "revoked") out.line("This device was revoked. Nothing is sent. Run connect with --reset to connect again.");
  else if (c.blocked === "expired") out.line("This device's key expired. Run connect with --reset to connect again.");
  else if (c.blocked === "reconnect") out.line("Sign-in expired. Run connect with --reset to connect again.");
  else if (c.blocked === "needs_reset") out.line("The server and this device disagree about the record chain. Run connect with --reset.");
  else if (c.blocked === "scope") out.line("Unexpected token scope. Nothing is sent; please update the plugin.");
  else if (c.blocked === "bug") out.line(`The server refused the request format (${c.last_error ?? "error"}). Nothing is sent; please update the plugin.`);
  if (c.purge?.length || ordersWait(ctx.paths)) out.line("Some waiting work still has to be deleted. Nothing is sent before that.");
  const now = computeStatus(ctx.paths, c, ctx.now());
  if (now.reason === "sends_failing") out.line(`Not sending: sends failing: ${now.last_error ?? "unavailable"}.${c.blocked ? "" : " Owl tries again on its own."}`);
  else if (now.reason === "plugin_outdated") out.line("Not sending: plug-in out of date: update it.");
  else if (now.reason === "insights_off") out.line("Not sending: insights are off.");
  else if (now.state === "waiting_review") out.line("Waiting for your review: a review box is open.");
  for (const l of reportLines(readJobs(ctx.paths.root), reportLabel(ctx.paths))) out.line(l);
  const history = c.history ?? [];
  if (history.length > 0) {
    out.line(`Failures (last ${history.length}, newest first):`);
    for (const f of [...history].reverse()) out.line(`  ${new Date(f.at).toISOString()}  ${f.code}`);
  }
  if (c.build_status && c.build_status !== "ok" && c.build_status !== "active") out.line(`Plug-in version notice: ${c.build_status}.`);
}

/** A resume is `start`ed by its caller, and finished here: last, so a stop that came meanwhile wins. */
export function setMode(ctx: Pick<Ctx, "paths">, out: Out, mode: Mode, cwd: string | undefined, start?: Start): void {
  const was = existsSync(ctx.paths.disconnectedFile);
  let unknown = false;
  try {
    changeState(ctx.paths.stateFile, (st) => {
      unknown = st.projects[REST] !== undefined;
      if (unknown) recallHere(ctx.paths, st);
      if (cwd !== undefined) setHere(ctx.paths, st, cwd, mode);
      else st.global = mode;
    });
    if (start && readState(ctx.paths.stateFile).global !== "on") dropOpen(ctx.paths.root); // what was asked before the stop is void
    start?.finish();
  } finally {
    // also when a disconnect took the lock away
    if (existsSync(ctx.paths.removingFile) || existsSync(ctx.paths.disconnectedFile) || !existsSync(ctx.paths.vaultFile)) wipeAsk(ctx.paths); // not even a saved name stays
  }
  if (!was && existsSync(ctx.paths.disconnectedFile)) dropModes(ctx.paths.stateFile); // `uninstall` ran meanwhile
  out.line(`${cwd !== undefined ? "This project" : "Capture"} is now ${mode}.`);
  if (unknown && mode === "on") out.line(STILL_STOPPED);
  if (cwd !== undefined && mode === "on" && lacksRunFile(ctx.paths)) out.line(PAUSED);
}

const NOT_SAVED = "Owl could not save your order to delete the work that waits on this computer.";

function modeIsSet(paths: Paths, mode: Mode, cwd: string | undefined): boolean {
  const { global, projects } = readState(paths.stateFile);
  return cwd === undefined ? global === mode : placesOf(cwd).every((p) => modeOf(projects, projectKey(p)) === mode);
}

/** A stop of one folder that paused everything is given again before the resume, or the folder would be on after it. */
const again = (cwd: string | undefined, global: Mode): string => (cwd !== undefined && global !== "on" ? "run the command again, then /onepeek-resume" : "run the command again");

/** A mode command that broke off: what counts now, on the disk, decides what is said. */
function modeFailed(paths: Paths, saved: boolean, mode: Mode, cwd: string | undefined): string {
  const { global } = readState(paths.stateFile);
  const who = cwd === undefined ? "Capture" : "This project";
  const now = modeIsSet(paths, mode, cwd) ? `${who} is ${mode}, but Owl could not finish the change.` : "Owl could not save the new mode, so it did not change.";
  const all = mode === "on" ? "" : global !== "on" ? ` Owl is ${global} everywhere, so nothing is sent.` : saved && modeIsSet(paths, mode, cwd) ? "" : " Owl could not be paused everywhere either, so work can still be sent.";
  return `${saved ? "" : `${NOT_SAVED} `}${now}${all}${saved ? " What waits is still deleted." : ""} Free some space and ${again(cwd, global)}.`;
}

/**
 * The person's command, without the file lock and without the key: the order to delete is saved, then the new mode counts.
 * False: that could not be done. Then nothing is sent: a resume is refused, and any other command leaves Owl not on.
 */
export function orderMode(paths: Paths, out: Out, mode: Mode, cwd: string | undefined): boolean {
  if (mode === "on" && cwd === undefined) return resume(paths, out);
  if (cwd === undefined) stopAll(paths); // first: it needs no room on the disk
  let saved = true;
  const save = (): void => {
    const order = orderFor(paths, mode, cwd);
    try {
      if (order) saveOrder(paths, order);
    } catch {
      saved = false;
    }
  };
  save();
  if (mode === "on" && !saved) {
    out.line(`${NOT_SAVED} ${NOTHING_CHANGED}`);
    return false;
  }
  try {
    setMode({ paths }, out, mode, cwd);
    // again: a helper may have carried the first one out before the mode changed, and a save may have come in between
    if (mode !== "on") save();
    if (!saved && readState(paths.stateFile).global === "on" && !stopAll(paths)) setMode({ paths }, out, "paused", undefined);
  } catch {
    if (mode !== "on" && readState(paths.stateFile).global === "on" && !(saved && modeIsSet(paths, mode, cwd))) stopAll(paths);
    out.line(modeFailed(paths, saved, mode, cwd));
    return false;
  } finally {
    endIfDisconnected(paths);
  }
  if (!saved) {
    const { global } = readState(paths.stateFile);
    out.line(`${NOT_SAVED} It is still here, so nothing is sent while Owl is ${global}${cwd === undefined ? "" : " everywhere"}. Free some space and ${again(cwd, global)}.`);
  }
  return saved;
}

const NOTHING_CHANGED = "So nothing was changed: Owl stays paused or off and nothing is sent. Run the command again.";

/** The end of a pause or an off: the order first, then the mode, and last the file that lets Owl run. */
function resume(paths: Paths, out: Out): boolean {
  const was = readState(paths.stateFile).global;
  let start: Start | undefined;
  let saved = false;
  try {
    start = beginStart(paths);
    const order = orderFor(paths, "on", undefined);
    if (order) saveOrder(paths, order);
    saved = true;
    setMode({ paths }, out, "on", undefined, start);
  } catch {
    const { global } = readState(paths.stateFile);
    const now = global === "on" ? "Owl was on and stays on." : `Owl stays ${global}, so nothing is asked or sent.`;
    const why = saved ? "Owl could not be started: the disk is full, its folder cannot be written, or you paused it meanwhile." : `${was === "on" ? "Owl could not save this." : NOT_SAVED}`;
    out.line(`${why} ${now} Free some space and run the command again.`);
    return false;
  } finally {
    start?.cancel();
    endIfDisconnected(paths);
  }
  return true;
}

/** Carries the order out. False: not now; the helper does it before anything is sent. After a resume it is only tried. */
export async function finishMode(ctx: Ctx, out: Out, mode: Mode, waitMs = 20_000): Promise<boolean> {
  if (!ordersWait(ctx.paths)) return true;
  const r = await withLock(ctx.paths.lockFile, () => purge(ctx), mode === "on" ? 0 : waitMs);
  if (mode === "on" || (r.ok && r.value)) return true;
  out.line(NOT_DELETED);
  return false;
}

export async function changeMode(ctx: Ctx, out: Out, mode: Mode, cwd: string | undefined, waitMs?: number): Promise<boolean> {
  return orderMode(ctx.paths, out, mode, cwd) && finishMode(ctx, out, mode, waitMs);
}

export function verify(ctx: Ctx, out: Out): boolean {
  const v = ctx.vault();
  const signer: Signer | undefined = ctx.signer();
  if (!v.install || !signer) {
    out.line("Not connected: nothing to verify.");
    return true;
  }
  const { events, firstBadLine: unread } = ctx.spool.events();
  const gone = events.find((e) => e.t === "damaged");
  const firstBadLine = gone?.t === "damaged" ? gone.line : unread;
  if (firstBadLine !== undefined) {
    out.line(`Spool entry ${firstBadLine + 1} failed to open: the file was edited, removed or reordered.`);
    return false;
  }
  const chain = ctx.spool.chain(v.install.install_id);
  const bad = firstBadSeq(chain, signer.publicJwk, ctx.spool.stored(v.install.install_id));
  if (bad !== undefined) {
    out.line(`The chain breaks at seq ${bad}.`);
    return false;
  }
  out.line(`Chain verified: ${chain.length} record(s), unbroken.`);
  return true;
}

const GONE = "Disconnected: the spool, keys and tokens on this device are deleted. Revoke the device in the web app too.";
const BUSY = "The helper is busy, so nothing was changed. Try again in a moment.";
/** UC-PLG-005: the key could not be reached or deleted, so nothing was changed. */
export const keyStoreMessage = (store: string): string => `The OS key store is unavailable (${store}). Nothing was changed: unlock the key store and run the command again.`;
const UNKNOWN = "The OS key store did not answer, so it is not known whether the key was deleted. Unlock the key store and run /onepeek-disconnect again to finish.";

const UNFINISHED_WORK = "The key is deleted, but work that waits on this computer could not be deleted now. Run /onepeek-disconnect again to finish.";

/** For a disconnect that had to wait for another one. */
const ENDED_BY_OTHER = `Another disconnect was running and has finished. ${GONE}`;
const KEY_STILL_HERE = "Not disconnected: Owl's key is still on this computer. Another disconnect could not delete it, or Owl was connected again meanwhile. Run /onepeek-disconnect again.";

/** The key went before the revoke: the refresh token in the vault can never be read again. */
export const NOT_REVOKED = "The earlier sign-in could not be revoked from this computer. Remove this device on the OnePeek connector page.";

/**
 * What a disconnect does once the key is gone; safe to run again after a crash. `disconnected` first: from here a hook of a
 * plug-in that is still enabled records nothing and opens nothing. The record of the key store goes last (a command starting
 * in between must not record a store whose key is gone), then the marker that says the cleanup is unfinished.
 */
async function wipe(paths: Paths, now: number): Promise<boolean> {
  writeFileSync(paths.disconnectedFile, String(now), { mode: 0o600 });
  try {
    await deleteForDisconnect(paths);
  } catch {
    return false; // the marker stays: the next disconnect or connect finishes it
  }
  for (const f of [paths.vaultFile, paths.spoolFile, paths.controlsFile, paths.consentFile, paths.setupLog, paths.askedFile]) rmSync(f, { force: true });
  dropConnected(paths.root);
  dropModes(paths.stateFile);
  for (const d of [paths.queueDir, paths.policyDir, paths.workDir, paths.connectingDir, dirname(paths.spoolFile)]) removeDir(d);
  dropJobs(paths.root);
  dropOrders(paths); // all work is gone
  rmSync(join(paths.root, "master.key"), { force: true }); // an unused key file, when the OS store held the key
  rmSync(paths.keyStoreFile, { force: true });
  rmSync(paths.removingFile, { force: true });
  return true;
}

/** F15: the server could not be told; Owl stays quiet and the next start of Claude Code finishes the disconnect. */
export const OFFLINE = "OnePeek could not be reached, so the disconnect is not finished. Owl records and sends nothing meanwhile and finishes it the next time Claude Code starts. To finish now, run /onepeek-disconnect again.";

/** The device disconnect route (LLD 4c "Disconnect"; contract `/installs/{install_id}/disconnect`). */
export const disconnectPath = (installId: string): string => `${PATHS.installs}/${installId}/disconnect`;

/**
 * Tells the server first, so the web shows Disconnected at once (LLD 4c). "done": 204, a 401 or any other refusal after the
 * call was sent (403 `key_revoked` or `install_disconnected` included), or a sign-in the server refuses to refresh (its
 * family is revoked already; the token revoke and the Hub finish the rest). "later": offline, 5xx or 429 (F15).
 */
async function tellServer(ctx: Ctx, api: Api, installId: string): Promise<"done" | "later"> {
  try {
    const v = ctx.vault();
    let token = v.access_token && (v.access_expires_at ?? 0) - 60_000 > ctx.now() ? v.access_token : undefined;
    if (!token) {
      if (!v.refresh_token) return "done";
      const r = await api.call("POST", PATHS.token, { form: { grant_type: "refresh_token", refresh_token: v.refresh_token, client_id: CLIENT_ID } });
      const b = r.body as { access_token?: string; refresh_token?: string } | undefined;
      if (r.status >= 500 || r.status === 429) return "later";
      if (r.status !== 200 || !b?.access_token || !b.refresh_token) return "done";
      ctx.saveVault({ ...ctx.vault(), refresh_token: b.refresh_token, access_token: b.access_token }); // rotated: the revoke below needs the new one
      token = b.access_token;
    }
    const r = await api.call("POST", disconnectPath(installId), { token });
    return r.status >= 500 || r.status === 429 ? "later" : "done";
  } catch {
    return "later";
  }
}

/** UC-PLG-005. False: nothing was changed (the reason is printed), or it is not known whether the key is gone. */
export async function uninstall(ctx: Ctx, out: Out): Promise<boolean> {
  const { paths } = ctx;
  const r = await withLock(paths.lockFile, async () => {
    const stored = await ctx.masterStore.read();
    if (stored.kind === "found" && !stored.key.equals(ctx.master)) return BUSY; // a disconnect and a new connect came in between
    if (stored.kind === "error" || (stored.kind === "missing" && existsSync(paths.vaultFile))) return keyStoreMessage(ctx.masterStore.name);
    const signer = ctx.signer();
    writeFileSync(paths.removingFile, "", { mode: 0o600 });
    const install = ctx.vault().install;
    if (signer && install && (await tellServer(ctx, new Api(ctx.info.apiBase, signer, ctx.fetchImpl, ctx.vault().dpop_nonce), install.install_id)) === "later") return OFFLINE; // F15: the marker stays
    const { refresh_token } = ctx.vault(); // after the call: a refresh in it rotated the token
    const key = await ctx.masterStore.remove();
    if (key === "unknown") return UNKNOWN; // the marker stays, so the next disconnect or connect can tell
    if (key === "failed") {
      rmSync(paths.removingFile, { force: true });
      return keyStoreMessage(ctx.masterStore.name);
    }
    if (signer && refresh_token) {
      const api = new Api(ctx.info.apiBase, signer, ctx.fetchImpl);
      await api.call("POST", PATHS.revoke, { form: { token: refresh_token, token_type_hint: "refresh_token", client_id: CLIENT_ID } }).catch(() => undefined);
    }
    return (await wipe(paths, ctx.now())) ? GONE : UNFINISHED_WORK;
  }, 20_000);
  const said = r.ok ? r.value : BUSY;
  out.line(said);
  return said === GONE;
}

export interface Leftover {
  tool: ToolId;
  paths: Paths;
  platform?: NodeJS.Platform;
  exec?: Exec;
  now?: () => number;
}

interface CleanupEnd {
  /** The tool is disconnected. */
  done: boolean;
  said: string;
  unrevoked?: boolean;
}

/** True when a disconnect was cut off after it deleted the key: only the cleanup is left to do. */
export async function cleanupPending(o: Leftover): Promise<boolean> {
  return existsSync(o.paths.removingFile) && (await readStored(o.paths.root, o.platform, o.exec, keyAccount(o.tool))).kind === "missing";
}

/**
 * Runs before a disconnect or a connect opens the key: finishes a disconnect that was cut off after its key delete. A key that
 * is still there means that disconnect never happened, so its marker goes; a store that does not answer changes nothing.
 * `disconnecting`: a disconnect command asked, so every end is told to the person; true when Owl is disconnected.
 */
export async function finishCleanup(o: Leftover, out: Out, disconnecting = false): Promise<boolean> {
  const { paths } = o;
  if (!disconnecting && !existsSync(paths.removingFile)) return false;
  const r = await withLock(paths.lockFile, async (): Promise<CleanupEnd | undefined> => {
    const marked = existsSync(paths.removingFile);
    if (!marked && !disconnecting) return undefined; // the disconnect was still running and has ended
    const { kind } = await readStored(paths.root, o.platform, o.exec, keyAccount(o.tool));
    if (kind === "found") {
      rmSync(paths.removingFile, { force: true });
      return { done: false, said: KEY_STILL_HERE };
    }
    const unrevoked = existsSync(paths.vaultFile);
    // without the marker a vault whose key is missing is not ours to clear: the other disconnect would have deleted it
    if (kind === "error" || (!marked && unrevoked)) return { done: false, said: keyStoreMessage(readJson<{ store?: string }>(paths.keyStoreFile, {}).store ?? "unknown store") };
    if (!marked) return { done: true, said: ENDED_BY_OTHER };
    if (!(await wipe(paths, (o.now ?? Date.now)()))) return { done: false, said: UNFINISHED_WORK };
    return { done: true, said: GONE, unrevoked };
  }, 20_000);
  const end: CleanupEnd | undefined = r.ok ? r.value : { done: false, said: BUSY };
  if (disconnecting && end) out.line(end.said);
  if (end?.unrevoked) out.line(NOT_REVOKED);
  return end?.done ?? false;
}

/** Never connected: no key, no sign-in and no record of a key store. A disconnect then must not make a key. */
export async function neverConnected(o: Leftover): Promise<boolean> {
  const { paths } = o;
  if ([paths.vaultFile, paths.spoolFile, paths.keyStoreFile, paths.removingFile].some((f) => existsSync(f))) return false;
  return (await readStored(paths.root, o.platform, o.exec, keyAccount(o.tool))).kind === "missing";
}

/** A disconnect before any connect: what is here goes, and hooks stay quiet after it. */
export async function disconnectUnconnected(o: Leftover, out: Out): Promise<boolean> {
  const r = await withLock(o.paths.lockFile, async () => ((await neverConnected(o)) ? ((await wipe(o.paths, (o.now ?? Date.now)())) ? GONE : UNFINISHED_WORK) : BUSY), 20_000);
  const said = r.ok ? r.value : BUSY;
  out.line(said);
  return said === GONE;
}

export { accessToken };

/**
 * F15: the next start of Claude Code finishes a disconnect that could not reach the server (the hook starts the drain with
 * `--finish-disconnect` while the `removing` marker stands). Silent: nobody is in the terminal. True when Owl is disconnected.
 */
export async function resumeDisconnect(o: Leftover, open: () => Promise<Ctx>): Promise<boolean> {
  const { paths } = o;
  if (!existsSync(paths.removingFile)) return false;
  const quiet: Out = { line: () => undefined };
  if (await cleanupPending(o)) return finishCleanup(o, quiet);
  // the key is still here: the call never reached the server. Opened under the lock, so a disconnect that ends meanwhile
  // cannot make openCtx mint a new key
  const r = await withLock(paths.lockFile, async () => (existsSync(paths.removingFile) && existsSync(paths.vaultFile) && (await readStored(paths.root, o.platform, o.exec, keyAccount(o.tool))).kind === "found" ? open() : undefined), 20_000);
  return r.ok && r.value !== undefined ? uninstall(r.value, quiet) : false;
}
