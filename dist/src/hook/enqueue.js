// The one hook entry. Before sign-in it writes only what Connect needs: the "asked" marker (AIP-C3). After sign-in it notes
// folder, event and time, shows the project question and asks (ask.ts); it starts the helper detached. It drops the
// prompt text (AIP-C4), never opens a session log, never touches the network or a model, never prints on failure, and
// ALWAYS exits 0 so it can never break the person's session. Imports are builtin and tiny (latency budget: p95 under 50 ms).
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../entry.js";
import { defaultPaths } from "../paths.js";
import { adapterFor } from "../adapters/index.js";
import { DEFAULT_TOOL, isToolId } from "../adapters/types.js";
import { isOff } from "../state/off.js";
import { CONNECT_ENV, DRAIN_ENV, interactive, pickEnv, TOOL_HOME_ENV } from "../state/env.js";
import { hasOldFiles } from "../state/old.js";
import { onAsk } from "./ask.js";
import { folderOff } from "../project/choices.js";
import { placesOf, projectOf } from "../project/key.js";
import { readJson, readState, savedState, takeConnected } from "../state/store.js";
import { HeartbeatTimer } from "../helper/heartbeat.js";
import { noEmailLine, notConnectedLine, OPENING } from "../words/state.js";
import { onExpansion, writeTicket } from "./typed.js";
import { noEmailDir, takeEnded, takeNoEmailToday } from "../state/store.js";
const CLOSING = new Set(["start", "compact", "end"]);
const BOX_EVENTS = new Set(["PreToolUse", "PostToolUse"]);
/** A person sits at this chat: the same signs as for opening the browser, without the need for a desktop. */
const attended = () => interactive(undefined, "darwin");
/** AIP-C3: the one line shown when the browser is about to open (LLD 4d). */
export const OPENED = OPENING;
/** Starts a Node script on its own, with only the named environment; the hook never waits for it. */
function detach(script, adapter, names, args = []) {
    const child = spawn(process.execPath, [script, ...args, `--tool=${adapter.id}`], { detached: true, stdio: "ignore", env: pickEnv(names), windowsHide: true });
    child.on("error", () => undefined);
    child.unref();
}
/** The person disconnected this install and has not reinstalled the plug-in since: record nothing, open nothing. */
function disconnected(home, adapter, toolHome) {
    if (existsSync(home.removingFile))
        return true; // a disconnect is running or was cut off
    if (!existsSync(home.disconnectedFile))
        return false;
    const at = adapter.autoConnect?.installedAt(toolHome);
    if (at === undefined || !(at > Number(readFileSync(home.disconnectedFile, "utf8"))))
        return true;
    rmSync(home.disconnectedFile, { force: true });
    return false;
}
/** AIP-C3: starts `connect` once per install; creating the marker is atomic, so of many sessions exactly one starts it. */
function connectOnce(home, adapter, cliJs, canOpen) {
    if (!adapter.autoConnect || !canOpen || existsSync(home.vaultFile) || existsSync(home.askedFile))
        return false;
    mkdirSync(home.root, { recursive: true, mode: 0o700 });
    try {
        writeFileSync(home.askedFile, "", { flag: "wx", mode: 0o600 });
    }
    catch {
        return false; // another session was first, or the folder cannot be written
    }
    if (existsSync(home.disconnectedFile)) {
        rmSync(home.askedFile, { force: true }); // `uninstall` ran since the check in handle
        return false;
    }
    writeTicket(home.root, "connect", ""); // the hook's own sign-in counts as the person's (LLD 4d)
    detach(cliJs, adapter, CONNECT_ENV, ["connect"]);
    return true;
}
/**
 * The helper is wanted although no chat opens, compacts or ends: a failed send's next try is due (`retry`), or the
 * heartbeat is due (Claude Code only). Local files only; never fails the hook.
 */
function helperDue(home, retry, heartbeat = true) {
    if (!existsSync(home.vaultFile))
        return false;
    try {
        const c = readJson(home.controlsFile, {});
        const now = Date.now();
        if (retry && (c.failures ?? 0) > 0 && !c.blocked && (c.next_attempt_at ?? 0) <= now)
            return true;
        return heartbeat && !c.blocked && !existsSync(home.removingFile) && !existsSync(home.disconnectedFile) && HeartbeatTimer.in(home.helperDir).due(now, false); // the helper's heartbeat, every 15 minutes while hooks fire
    }
    catch {
        return false;
    }
}
/** J3, J4: a sign-in that ended without connecting is said once, at the next message. */
function endedLine(home) {
    try {
        const why = takeEnded(home.root);
        return why ? notConnectedLine(why) : undefined;
    }
    catch {
        return undefined;
    }
}
/** J13: this project's daily or past job waits for a git user.email; said at most once a day per project (LLD 4d). */
function noEmailToday(home, cwd) {
    try {
        if (!existsSync(noEmailDir(home.root)) || !existsSync(home.vaultFile))
            return undefined; // the usual case: one look
        const key = projectOf(cwd)?.key;
        return key && takeNoEmailToday(home.root, key, Date.now()) ? noEmailLine() : undefined;
    }
    catch {
        return undefined;
    }
}
function readStdin() {
    try {
        return readFileSync(0, "utf8").slice(0, 262144);
    }
    catch {
        return "";
    }
}
/** The hook names its tool with one `--tool=<id>` argument (the installer writes it); none means the default tool. */
export function toolAdapter(argv) {
    const flag = argv.find((a) => a.startsWith("--tool="));
    if (flag === undefined)
        return adapterFor(DEFAULT_TOOL);
    const id = flag.slice("--tool=".length);
    return isToolId(id) ? adapterFor(id) : undefined;
}
export function handle(raw, home = defaultPaths(), helperJs = fileURLToPath(new URL("../cli/drain.js", import.meta.url)), adapter = adapterFor(DEFAULT_TOOL), canOpen = interactive(), toolHome = adapter?.defaultHome(pickEnv(TOOL_HOME_ENV)) ?? "", canAsk = attended()) {
    if (!adapter?.on)
        return undefined;
    let ev;
    try {
        ev = JSON.parse(raw);
    }
    catch {
        return undefined;
    }
    if (!ev || typeof ev !== "object" || Array.isArray(ev))
        return undefined;
    if (ev["hook_event_name"] === "UserPromptExpansion") {
        if (adapter.id === DEFAULT_TOOL)
            onExpansion(ev, home.root); // the person typed the command: its one-use ticket
        return undefined;
    }
    if (BOX_EVENTS.has(String(ev["hook_event_name"]))) {
        const said = adapter.id === DEFAULT_TOOL && !disconnected(home, adapter, toolHome) ? onAsk(ev, home, canAsk) : undefined;
        if (said?.helper || helperDue(home, false, adapter.id === DEFAULT_TOOL))
            detach(helperJs, adapter, DRAIN_ENV);
        const { helper: _, ...out } = said ?? {};
        return Object.keys(out).length > 0 ? JSON.stringify(out) : undefined;
    }
    const hook = adapter.hookInput(ev); // drops every field but these (AIP-J5)
    if (!hook)
        return undefined;
    const { event: name, cwd } = hook;
    // F15: a disconnect that could not reach the server finishes at the next start; the hook itself touches no key store
    if (name === "start" && existsSync(home.removingFile)) {
        detach(helperJs, adapter, DRAIN_ENV, ["--finish-disconnect"]);
        return undefined;
    }
    const { global } = (existsSync(home.vaultFile) ? readState : savedState)(home.stateFile); // before sign-in there is nothing that could run
    if (isOff(home) || global !== "on" || placesOf(cwd).some((p) => folderOff(home.stateFile, p))) {
        if (adapter.id === DEFAULT_TOOL && existsSync(home.vaultFile))
            onAsk(ev, home, false); // off or paused, everywhere or here: only notes that keep this chat silent
        if (CLOSING.has(name) && hasOldFiles(home))
            detach(helperJs, adapter, DRAIN_ENV, ["--wipe-only"]); // records and sends nothing
        else if (!disconnected(home, adapter, toolHome) && helperDue(home, false, adapter.id === DEFAULT_TOOL))
            detach(helperJs, adapter, DRAIN_ENV); // signs nothing: only says "paused"
        return undefined;
    }
    if (disconnected(home, adapter, toolHome))
        return undefined;
    const opened = (name === "start" || name === "prompt") && connectOnce(home, adapter, join(dirname(helperJs), "cli.js"), canOpen);
    // the helper sends what waits, and wipes what 0.1.0 left here, also when the person never signed in
    if ((CLOSING.has(name) && (existsSync(home.vaultFile) || hasOldFiles(home))) || (!CLOSING.has(name) && helperDue(home, true, adapter.id === DEFAULT_TOOL)))
        detach(helperJs, adapter, DRAIN_ENV, name === "start" ? ["--session-start"] : []);
    const out = adapter.id === DEFAULT_TOOL ? onAsk(ev, home, canAsk) : undefined;
    // after Connect, the next message shows the one line (decision 621)
    const first = name !== "prompt" ? undefined : existsSync(home.vaultFile) ? takeConnected(home.root) : endedLine(home);
    const noEmail = (name === "start" || name === "prompt") && adapter.id === DEFAULT_TOOL ? noEmailToday(home, cwd) : undefined;
    const line = first && noEmail ? `${first} ${noEmail}` : (first ?? noEmail);
    if (!opened && !out && !line)
        return undefined;
    const said = opened ? OPENED : line && out?.systemMessage ? `${line} ${out.systemMessage}` : (line ?? out?.systemMessage);
    return JSON.stringify({ ...out, ...(said ? { systemMessage: said } : {}) });
}
function main() {
    if (process.env["ONEPEEK_WORKLOG_INTERNAL"] === "1")
        return; // E2: the helper's own headless run never logs itself
    try {
        const adapter = toolAdapter(process.argv.slice(2));
        if (!adapter)
            return;
        const out = handle(readStdin(), defaultPaths(adapter.id), undefined, adapter);
        if (out)
            process.stdout.write(out + "\n");
    }
    catch {
        // never fail the person's session
    }
}
if (isMain(import.meta.url)) {
    main();
    process.exitCode = 0;
}
