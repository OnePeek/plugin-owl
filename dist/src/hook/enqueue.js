// The one hook entry (LLD §5.2, rules B1, C1). It only appends one line to a local queue file and, on a closing event,
// starts the helper detached. When the tool is not connected it starts sign-in once (AIP-C3); a prompt event does only
// that: its text is dropped (AIP-C4). It never reads the transcript, never touches the network or a model, never prints on
// failure, and ALWAYS exits 0 so it can never break the person's session. Imports are builtin and tiny on purpose
// (latency budget: p95 under 50 ms added).
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../entry.js";
import { defaultPaths } from "../paths.js";
import { adapterFor } from "../adapters/index.js";
import { DEFAULT_TOOL, isToolId } from "../adapters/types.js";
import { isOff } from "../state/off.js";
import { CONNECT_ENV, DRAIN_ENV, interactive, pickEnv, TOOL_HOME_ENV } from "../state/env.js";
import { captureAllowed, projectKey, readState, writeState } from "../state/store.js";
const CLOSING = new Set(["start", "compact", "end"]);
export const NOTICE = "OnePeek work log is on: it counts your AI-assisted activity and, only if you said yes at connect, sends short cleaned summaries after a 2 minute hold. " +
    "Pause with /onepeek-pause, stop with /onepeek-off, see pending items with /onepeek-preview.";
/** AIP-C3: the one line shown when the browser is about to open. */
export const OPENED = "OnePeek Owl is opening your browser so you can connect. If no page opens, or to do it later, run /onepeek-connect.";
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
    detach(cliJs, adapter, CONNECT_ENV, ["connect"]);
    return true;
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
export function handle(raw, home = defaultPaths(), helperJs = fileURLToPath(new URL("../cli/drain.js", import.meta.url)), adapter = adapterFor(DEFAULT_TOOL), canOpen = interactive(), toolHome = adapter?.defaultHome(pickEnv(TOOL_HOME_ENV)) ?? "") {
    if (!adapter)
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
    const hook = adapter.hookInput(ev); // drops every field but these (AIP-J5)
    if (!hook)
        return undefined;
    const { event: name, sessionId: sid, cwd, transcriptPath: transcript } = hook;
    if (isOff(home))
        return undefined;
    const state = readState(home.stateFile);
    if (!captureAllowed(state, projectKey(cwd)))
        return undefined;
    if (disconnected(home, adapter, toolHome))
        return undefined;
    const opened = (name === "start" || name === "prompt") && connectOnce(home, adapter, join(dirname(helperJs), "cli.js"), canOpen);
    const say = (lines) => (lines.length > 0 ? JSON.stringify({ systemMessage: lines.join("\n") }) : undefined);
    if (name === "prompt")
        return say(opened ? [OPENED] : []); // never queued (AIP-C4)
    mkdirSync(home.queueDir, { recursive: true, mode: 0o700 });
    const file = join(home.queueDir, `${sid}.jsonl`);
    appendFileSync(file, JSON.stringify({ e: name, ts: Date.now(), cwd, tp: transcript, ...(hook.model ? { m: hook.model } : {}) }) + "\n", { mode: 0o600 });
    chmodSync(file, 0o600);
    if (existsSync(home.disconnectedFile)) {
        rmSync(home.queueDir, { recursive: true, force: true }); // `uninstall` ran since the check above and may have missed this line
        return undefined;
    }
    if (CLOSING.has(name)) {
        detach(helperJs, adapter, DRAIN_ENV);
    }
    if (name === "start" && !state.notice_shown) {
        state.notice_shown = true;
        writeState(home.stateFile, state);
        if (existsSync(home.disconnectedFile)) {
            rmSync(home.stateFile, { force: true }); // as for the queue line above
            return undefined;
        }
        return say(opened ? [NOTICE, OPENED] : [NOTICE]);
    }
    return say(opened ? [OPENED] : []);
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
