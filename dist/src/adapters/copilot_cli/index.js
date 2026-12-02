// The GitHub Copilot CLI adapter (decision 196, spec 9.2): a hooks file in ~/.copilot/hooks/, the session log at
// ~/.copilot/session-state/<session id>/events.jsonl (sessionEnd gives no path). Usage only: Copilot CLI has no tool-free
// headless mode (AIP-J7).
//
// UNTESTED on real logs: built from the documented hook input (camelCase `sessionId`, `cwd`; sessionStart carries `source`,
// sessionEnd carries `reason`) and the events.jsonl shape (`{type, data, id, timestamp}` per line, `session.start` first,
// then user.message, assistant.message, tool.execution_start / tool.execution_complete, subagent.started). That log is not
// an official interface: a log that does not start with `session.start` is refused as `unsupported_format`.
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { cleanModel, cleanVersion, finishUsage, insideAndSmall, lineDelta, lines, newTally, SESSION_ID, stamp } from "../measure.js";
import { flatLists } from "../hookfiles.js";
/**
 * Copilot's `success` on a shell tool is not documented as the command's exit status (benign failures also say false), so
 * test and build outcomes are not measured.
 */
export const COPILOT_UNSUPPORTED = ["tests", "builds"];
const NAMED = { sessionStart: "start", sessionEnd: "end", userPromptSubmitted: "turn", postToolUse: "turn" };
export function copilotToolKind(name) {
    switch (name) {
        case "bash":
        case "powershell":
        case "read_bash":
        case "write_bash":
        case "stop_bash":
            return "shell";
        case "view":
            return "read";
        case "edit":
        case "str_replace":
        case "str_replace_editor":
            return "edit";
        case "create":
            return "write";
        case "grep":
        case "glob":
            return "search";
        case "web_fetch":
        case "web_search":
            return "web";
        case "task":
            return "subagent";
        default:
            return name.includes("-") ? "mcp" : "other"; // MCP tools are named <server>-<tool>
    }
}
const str = (v) => (typeof v === "string" ? v : "");
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
export function parseEvents(raw) {
    const t = newTally();
    const steps = [];
    const pending = new Map();
    let version;
    let first = true;
    for (const line of raw.split("\n")) {
        if (line.length < 2)
            continue;
        let d;
        try {
            d = obj(JSON.parse(line));
        }
        catch {
            continue;
        }
        const type = str(d["type"]);
        const data = obj(d["data"]);
        const ts = stamp(d["timestamp"]);
        if (first) {
            if (type !== "session.start" || str(data["sessionId"]) === "" || !Number.isFinite(ts))
                return { ok: false, reason: "unsupported_format" };
            version = cleanVersion(data["copilotVersion"]);
            first = false;
            t.stamps.push(ts);
            continue;
        }
        if (!Number.isFinite(ts))
            continue;
        const sub = str(data["parentToolCallId"]) !== ""; // a sub-agent's own turns are not the person's session turns
        switch (type) {
            case "user.message":
                if (str(data["content"]).trim() === "")
                    break;
                t.prompts++;
                t.stamps.push(ts);
                steps.push({ kind: "prompt", ts, text: str(data["content"]) });
                break;
            case "assistant.message": {
                t.stamps.push(ts);
                if (sub)
                    break;
                t.turns++;
                const m = cleanModel(data["model"]);
                if (m)
                    t.models.set(m, (t.models.get(m) ?? 0) + 1);
                if (str(data["content"]).trim() !== "")
                    steps.push({ kind: "reply", ts, text: str(data["content"]) });
                break;
            }
            case "tool.execution_start": {
                t.stamps.push(ts);
                if (sub)
                    break;
                const name = str(data["toolName"]);
                if (name === "")
                    break;
                const args = obj(data["arguments"]);
                t.calls[copilotToolKind(name)]++;
                const step = { kind: "tool", ts, name, target: "" };
                if (name === "edit" || name === "str_replace") {
                    const dl = lineDelta(args["old_str"], args["new_str"]);
                    t.added += dl.added;
                    t.removed += dl.removed;
                    step.added = dl.added;
                    step.removed = dl.removed;
                }
                else if (name === "create") {
                    const n = lines(args["file_text"]).length;
                    t.added += n;
                    step.added = n;
                }
                else if (copilotToolKind(name) === "shell") {
                    step.command = str(args["command"]).slice(0, 300);
                }
                const id = str(data["toolCallId"]);
                if (id)
                    pending.set(id, step);
                steps.push(step);
                break;
            }
            case "tool.execution_complete": {
                t.stamps.push(ts);
                const st = pending.get(str(data["toolCallId"]));
                if (st && typeof data["success"] === "boolean")
                    st.ok = data["success"];
                break;
            }
            case "subagent.started":
                t.subagents++;
                break;
            default:
                break;
        }
    }
    if (first)
        return { ok: true, parsed: { usage: undefined, steps: [] } }; // an empty log: nothing to count, the session is skipped
    return { ok: true, parsed: { usage: finishUsage(t, COPILOT_UNSUPPORTED), steps, ...(version ? { version } : {}) } };
}
export const copilotCli = {
    id: "copilot_cli",
    hookInput(ev) {
        // The hook input names no event; the installer registers the same command for sessionStart, sessionEnd and the
        // per-activity hooks userPromptSubmitted and postToolUse, and the fields tell them apart (`reason` only on sessionEnd,
        // `source` only on sessionStart, `prompt` only on userPromptSubmitted, `toolName` on postToolUse). A named event wins.
        // The activity hooks are `turn` lines: they only keep the queue fresh, so a long session is never swept as idle.
        const named = typeof ev["hookEventName"] === "string" ? NAMED[ev["hookEventName"]] : undefined;
        const event = named ?? ("reason" in ev ? "end" : "source" in ev ? "start" : "prompt" in ev || "toolName" in ev ? "turn" : undefined);
        const sid = str(ev["sessionId"]);
        if (!event || !SESSION_ID.test(sid))
            return undefined;
        return { event, sessionId: sid, cwd: str(ev["cwd"]).slice(0, 1024), transcriptPath: "" }; // sessionEnd gives no path
    },
    defaultHome: (env) => join(env["HOME"] || env["USERPROFILE"] || "", ".copilot"),
    /** Only `session-state/<session id>/events.jsonl` inside Copilot's own folder, at most 50 MB. */
    logAllowed: (path, toolHome, sessionId) => SESSION_ID.test(sessionId) && basename(path) === "events.jsonl" && basename(dirname(path)) === sessionId && insideAndSmall(path, join(toolHome, "session-state")),
    locateLog: (toolHome, sessionId) => (SESSION_ID.test(sessionId) ? join(toolHome, "session-state", sessionId, "events.jsonl") : undefined),
    parse: parseEvents,
    sessionEndHook: true,
    writesSummary: false,
    testedOnRealLogs: false,
    // OnePeek Owl's own file in the user hooks folder; camelCase event names, so the hook input is camelCase (hookInput).
    // Every event hookInput names is registered: the per-activity ones keep a long session marked as running.
    hookFile: {
        path: (toolHome) => join(toolHome, "hooks", "onepeek-owl.json"),
        installed: (toolHome) => existsSync(toolHome),
        ...flatLists(Object.keys(NAMED), (cmd) => ({ type: "command", bash: cmd.sh, powershell: cmd.ps, timeoutSec: 5 })),
    },
};
