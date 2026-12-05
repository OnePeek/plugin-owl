// The one hook entry. Before sign-in it writes only what Connect needs: the "asked" marker (AIP-C3). After sign-in it notes
// folder, event and time, shows the project question and asks (ask.ts); it starts the helper detached. It drops the
// prompt text (AIP-C4), never opens a session log, never touches the network or a model, never prints on failure, and
// ALWAYS exits 0 so it can never break the person's session. Imports are builtin and tiny (latency budget: p95 under 50 ms).
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../entry.js";
import { defaultPaths, type Paths } from "../paths.js";
import { adapterFor } from "../adapters/index.js";
import { DEFAULT_TOOL, isToolId, type Adapter } from "../adapters/types.js";
import { isOff } from "../state/off.js";
import { CONNECT_ENV, DRAIN_ENV, interactive, pickEnv, TOOL_HOME_ENV } from "../state/env.js";
import { hasOldFiles } from "../state/old.js";
import { onAsk } from "./ask.js";
import { folderOff } from "../project/choices.js";
import { placesOf, projectOf } from "../project/key.js";
import { readJson, readState, savedState, takeConnected } from "../state/store.js";
import { HeartbeatTimer, statusFile } from "../helper/heartbeat.js";
import { sessionMark, setSessionMark } from "../helper/since.js";
import { serverDay } from "../ask/email.js";
import { internalRun } from "../ask/hourly.js";
import type { Controls } from "../cli/ctx.js";
import { NOT_CONNECTED_NUDGE, notConnectedLine, OPENING, sessionLine } from "../words/state.js";
import { onExpansion, writeTicket } from "./typed.js";
import { takeEnded } from "../state/store.js";

const CLOSING = new Set(["start", "compact", "end"]);

const BOX_EVENTS = new Set(["PreToolUse", "PostToolUse"]);

/** A person sits at this chat: the same signs as for opening the browser, without the need for a desktop. */
const attended = (): boolean => interactive(undefined, "darwin");

/** AIP-C3: the one line shown when the browser is about to open (LLD 4d). */
export const OPENED = OPENING;

/** Starts a Node script on its own, with only the named environment; the hook never waits for it. */
function detach(script: string, adapter: Adapter, names: readonly string[], args: string[] = []): void {
  const child = spawn(process.execPath, [script, ...args, `--tool=${adapter.id}`], { detached: true, stdio: "ignore", env: pickEnv(names), windowsHide: true });
  child.on("error", () => undefined);
  child.unref();
}

/** The person disconnected this install and has not reinstalled the plug-in since: record nothing, open nothing. */
function disconnected(home: Paths, adapter: Adapter, toolHome: string): boolean {
  if (existsSync(home.removingFile)) return true; // a disconnect is running or was cut off
  if (!existsSync(home.disconnectedFile)) return false;
  const at = adapter.autoConnect?.installedAt(toolHome);
  if (at === undefined || !(at > Number(readFileSync(home.disconnectedFile, "utf8")))) return true;
  rmSync(home.disconnectedFile, { force: true });
  return false;
}

/** Starts `connect` detached, with the hook's own ticket (the hook's sign-in counts as the person's, LLD 4d). */
function startConnect(home: Paths, adapter: Adapter, cliJs: string): boolean {
  if (existsSync(home.disconnectedFile)) return false; // `uninstall` ran since the check in handle
  writeTicket(home.root, "connect", "");
  detach(cliJs, adapter, CONNECT_ENV, ["connect"]);
  return true;
}

/**
 * The day's one connect start (LLD 4e J23): an exclusive create of `connect-nudge.<server day>` (older days go). The prompt's
 * once-per-install start and the session start's daily nudge both take it, so of many sessions exactly one opens a page a day.
 */
function takeDay(home: Paths, now: number): boolean {
  const day = serverDay(home.root, now);
  try {
    mkdirSync(home.root, { recursive: true, mode: 0o700 });
    writeFileSync(join(home.root, `connect-nudge.${day}`), "", { flag: "wx", mode: 0o600 });
  } catch {
    return false; // taken today already, or the folder cannot be written
  }
  try {
    for (const n of readdirSync(home.root)) if (n.startsWith("connect-nudge.") && n !== `connect-nudge.${day}`) rmSync(join(home.root, n), { force: true });
  } catch {
    // an old mark stays; the day's own mark already holds
  }
  return true;
}

/** AIP-C3: starts `connect` once per install at a prompt; the `asked` marker and the day's mark keep it to one page. */
function connectOnce(home: Paths, adapter: Adapter, cliJs: string, canOpen: boolean, now: number): boolean {
  if (!adapter.autoConnect || !canOpen || existsSync(home.vaultFile) || existsSync(home.askedFile) || !takeDay(home, now)) return false;
  try {
    writeFileSync(home.askedFile, "", { flag: "wx", mode: 0o600 });
  } catch {
    // asked meanwhile by a hand-run connect; the day's mark already holds the start
  }
  return startConnect(home, adapter, cliJs);
}

/**
 * LLD 4e "Nudges" (J23): an interactive session starts and Owl is not connected: the "isn't connected" line shows at most
 * once per server day, whether or not a browser can open (decision 1055); only the connect start with it needs a display.
 */
function connectToday(home: Paths, adapter: Adapter, cliJs: string, canOpen: boolean, now: number): boolean {
  if (!adapter.autoConnect || existsSync(home.vaultFile) || existsSync(home.disconnectedFile) || !takeDay(home, now)) return false; // after a disconnect: nothing until a reinstall or the command
  if (!canOpen) return true; // the line only: no browser can open here
  try {
    writeFileSync(home.askedFile, "", { flag: "wx", mode: 0o600 }); // the prompt's once-per-install start does not open it again
  } catch {
    // asked already: only the once-per-install marker was there
  }
  startConnect(home, adapter, cliJs);
  return true;
}

/**
 * LLD 4e "Nudges" (J24): at an interactive session start, at most one line from the helper's status file (counts and
 * states only), and only when its counts were made from the current session mark; then the mark moves on.
 */
function sessionStartLine(home: Paths, now: number): string | undefined {
  try {
    if (!existsSync(home.vaultFile)) return undefined;
    const st = readJson<{ session_mark?: unknown; insights_since_session?: unknown; past_done_since_session?: unknown; projects?: unknown }>(statusFile(home.helperDir), {});
    if (!("session_mark" in st) || st.session_mark !== (sessionMark(home.root) ?? null)) return undefined; // counts from another mark
    const num = (v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v > 0 ? v : 0);
    const projects = Array.isArray(st.projects) ? st.projects : [];
    const emailWaiting = projects.filter((p) => (p as { email_wanted?: unknown })?.email_wanted === true).length;
    const line = sessionLine({ insights: num(st.insights_since_session), pastDone: num(st.past_done_since_session), emailWaiting });
    setSessionMark(home.root, now);
    return line;
  } catch {
    return undefined;
  }
}

/**
 * The helper is wanted although no chat opens, compacts or ends: a failed send's next try is due (`retry`), or the
 * heartbeat is due (Claude Code only). Local files only; never fails the hook.
 */
function helperDue(home: Paths, retry: boolean, heartbeat = true): boolean {
  if (!existsSync(home.vaultFile)) return false;
  try {
    const c = readJson<Controls>(home.controlsFile, {});
    const now = Date.now();
    if (retry && (c.failures ?? 0) > 0 && !c.blocked && (c.next_attempt_at ?? 0) <= now) return true;
    return heartbeat && !c.blocked && !existsSync(home.removingFile) && !existsSync(home.disconnectedFile) && HeartbeatTimer.in(home.helperDir).due(now, false); // the helper's heartbeat, every 15 minutes while hooks fire
  } catch {
    return false;
  }
}

/** J3, J4: a sign-in that ended without connecting is said once, at the next message. */
function endedLine(home: Paths): string | undefined {
  try {
    const why = takeEnded(home.root);
    return why ? notConnectedLine(why) : undefined;
  } catch {
    return undefined;
  }
}

function readStdin(): string {
  try {
    return readFileSync(0, "utf8").slice(0, 262144);
  } catch {
    return "";
  }
}

/** The hook names its tool with one `--tool=<id>` argument (the installer writes it); none means the default tool. */
export function toolAdapter(argv: string[]): Adapter | undefined {
  const flag = argv.find((a) => a.startsWith("--tool="));
  if (flag === undefined) return adapterFor(DEFAULT_TOOL);
  const id = flag.slice("--tool=".length);
  return isToolId(id) ? adapterFor(id) : undefined;
}

export function handle(raw: string, home: Paths = defaultPaths(), helperJs = fileURLToPath(new URL("../cli/drain.js", import.meta.url)), adapter: Adapter | undefined = adapterFor(DEFAULT_TOOL), canOpen = interactive(), toolHome = adapter?.defaultHome(pickEnv(TOOL_HOME_ENV)) ?? "", canAsk = attended()): string | undefined {
  if (!adapter?.on) return undefined;
  let ev: Record<string, unknown>;
  try {
    ev = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (!ev || typeof ev !== "object" || Array.isArray(ev)) return undefined;
  if (ev["hook_event_name"] === "UserPromptExpansion") {
    if (adapter.id === DEFAULT_TOOL) onExpansion(ev, home.root); // the person typed the command: its one-use ticket
    return undefined;
  }
  if (BOX_EVENTS.has(String(ev["hook_event_name"]))) {
    const said = adapter.id === DEFAULT_TOOL && !disconnected(home, adapter, toolHome) ? onAsk(ev, home, canAsk) : undefined;
    if (said?.helper || helperDue(home, false, adapter.id === DEFAULT_TOOL)) detach(helperJs, adapter, DRAIN_ENV);
    const { helper: _, ...out } = said ?? {};
    return Object.keys(out).length > 0 ? JSON.stringify(out) : undefined;
  }
  const hook = adapter.hookInput(ev); // drops every field but these (AIP-J5)
  if (!hook) return undefined;
  const { event: name, cwd } = hook;
  // F15: a disconnect that could not reach the server finishes at the next start; the hook itself touches no key store
  if (name === "start" && existsSync(home.removingFile)) {
    detach(helperJs, adapter, DRAIN_ENV, ["--finish-disconnect"]);
    return undefined;
  }

  const { global } = (existsSync(home.vaultFile) ? readState : savedState)(home.stateFile); // before sign-in there is nothing that could run
  if (isOff(home) || global !== "on" || placesOf(cwd).some((p) => folderOff(home.stateFile, p))) {
    if (adapter.id === DEFAULT_TOOL && existsSync(home.vaultFile)) onAsk(ev, home, false); // off or paused, everywhere or here: only notes that keep this chat silent
    if (CLOSING.has(name) && hasOldFiles(home)) detach(helperJs, adapter, DRAIN_ENV, ["--wipe-only"]); // records and sends nothing
    else if (!disconnected(home, adapter, toolHome) && helperDue(home, false, adapter.id === DEFAULT_TOOL)) detach(helperJs, adapter, DRAIN_ENV); // signs nothing: only says "paused"
    return undefined;
  }
  if (disconnected(home, adapter, toolHome)) return undefined;
  const now = Date.now();
  // LLD 4e "Nudges": only at the start of a session a person sits at; never headless, in Owl's own runs or in plan mode
  const nudge = name === "start" && canAsk && !internalRun() && ev["permission_mode"] !== "plan";
  const cliJs = join(dirname(helperJs), "cli.js");
  const nudged = nudge && connectToday(home, adapter, cliJs, canOpen, now);
  const opened = !nudged && name === "prompt" && connectOnce(home, adapter, cliJs, canOpen, now);
  // the helper sends what waits, and wipes what 0.1.0 left here, also when the person never signed in
  if ((CLOSING.has(name) && (existsSync(home.vaultFile) || hasOldFiles(home))) || (!CLOSING.has(name) && helperDue(home, true, adapter.id === DEFAULT_TOOL))) detach(helperJs, adapter, DRAIN_ENV, name === "start" ? ["--session-start"] : []);
  const out = adapter.id === DEFAULT_TOOL ? onAsk(ev, home, canAsk) : undefined;
  // after Connect, the next message shows the one line (decision 621)
  const first = name !== "prompt" ? undefined : existsSync(home.vaultFile) ? takeConnected(home.root) : endedLine(home);
  const counts = nudge && adapter.id === DEFAULT_TOOL ? sessionStartLine(home, now) : undefined;
  const line = first ?? counts;
  if (!opened && !nudged && !out && !line) return undefined;
  const said = nudged ? NOT_CONNECTED_NUDGE : opened ? OPENED : line && out?.systemMessage ? `${line} ${out.systemMessage}` : (line ?? out?.systemMessage);
  return JSON.stringify({ ...out, ...(said ? { systemMessage: said } : {}) });
}

function main(): void {
  if (process.env["ONEPEEK_WORKLOG_INTERNAL"] === "1") return; // E2: the helper's own headless run never logs itself
  try {
    const adapter = toolAdapter(process.argv.slice(2));
    if (!adapter) return;
    const out = handle(readStdin(), defaultPaths(adapter.id), undefined, adapter);
    if (out) process.stdout.write(out + "\n");
  } catch {
    // never fail the person's session
  }
}

if (isMain(import.meta.url)) {
  main();
  process.exitCode = 0;
}
