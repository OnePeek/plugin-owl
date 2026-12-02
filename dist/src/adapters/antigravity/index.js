// The Antigravity adapter (decision 196, spec 9.2): hooks in ~/.gemini/config/hooks.json; the transcript at
// <app data>/brain/<conversation id>/.system_generated/logs/transcript.jsonl, where <app data> is ~/.gemini/antigravity-cli
// (CLI), ~/.gemini/antigravity (App) or ~/.gemini/antigravity-ide (IDE). Antigravity has no session-end hook: `Stop` with
// `fullyIdle: true` is a finished turn, and the idle wait ends the session. Usage only (AIP-J7).
//
// UNTESTED on real logs: built from the documented hook input (camelCase conversationId, transcriptPath, cwd, fullyIdle)
// and the documented transcript step shape (`{step_index, source, type, status, created_at, content, tool_calls[]}`;
// USER_INPUT, PLANNER_RESPONSE with tool_calls {name, args}). A log whose first record has no numeric `step_index` and
// string `type` is refused as `unsupported_format`.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { finishUsage, insideAndSmall, lineDelta, lines, newTally, SESSION_ID, stamp } from "../measure.js";
import { namedGroup } from "../hookfiles.js";
/**
 * The transcript names no model (only a settings-change line, indirectly) and a command's result record gives no exit
 * code, so models, tests and builds are not measured.
 */
export const ANTIGRAVITY_UNSUPPORTED = ["models", "tests", "builds"];
const APP_DIRS = ["antigravity-cli", "antigravity", "antigravity-ide"];
const LOG_TAIL = (sid) => [sid, ".system_generated", "logs", "transcript.jsonl"].join(sep);
export function antigravityToolKind(name) {
    if (name === "call_mcp_tool" || name.startsWith("mcp_") || name === "read_resource" || name === "list_resources")
        return "mcp";
    switch (name) {
        case "read_file":
        case "view_file":
            return "read";
        case "edit_file":
        case "replace_file_content":
        case "multi_replace_file_content":
            return "edit";
        case "write_file":
        case "write_to_file":
            return "write";
        case "run_command":
        case "manage_task":
            return "shell";
        case "grep_search":
        case "find_by_name":
        case "list_dir":
        case "list_directory":
        case "codebase_search":
            return "search";
        case "search_web":
        case "read_url_content":
            return "web";
        case "invoke_subagent":
            return "subagent";
        default:
            return "other";
    }
}
const str = (v) => (typeof v === "string" ? v : "");
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
/** The documented payloads write the path with a leading `~`. */
function expandHome(p) {
    return p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p;
}
export function parseSteps(raw) {
    const t = newTally();
    const steps = [];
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
        if (typeof d["step_index"] !== "number" || typeof d["type"] !== "string") {
            if (first)
                return { ok: false, reason: "unsupported_format" };
            continue;
        }
        first = false;
        const ts = stamp(d["created_at"]);
        if (!Number.isFinite(ts))
            continue;
        const type = d["type"];
        if (type === "USER_INPUT") {
            if (str(d["content"]).trim() === "")
                continue;
            t.prompts++;
            t.stamps.push(ts);
            steps.push({ kind: "prompt", ts, text: str(d["content"]) });
        }
        else if (type === "PLANNER_RESPONSE") {
            t.stamps.push(ts);
            t.turns++;
            if (str(d["content"]).trim() !== "")
                steps.push({ kind: "reply", ts, text: str(d["content"]) });
            for (const c of Array.isArray(d["tool_calls"]) ? d["tool_calls"] : []) {
                const name = str(obj(c)["name"]);
                if (name === "")
                    continue;
                const args = obj(obj(c)["args"]);
                const kind = antigravityToolKind(name);
                t.calls[kind]++;
                const step = { kind: "tool", ts, name, target: "" };
                if (kind === "edit") {
                    const dl = lineDelta(args["Target"] ?? args["TargetContent"], args["Replacement"] ?? args["ReplacementContent"]);
                    t.added += dl.added;
                    t.removed += dl.removed;
                    step.added = dl.added;
                    step.removed = dl.removed;
                }
                else if (kind === "write") {
                    const n = lines(args["Content"] ?? args["CodeContent"]).length;
                    t.added += n;
                    step.added = n;
                }
                else if (kind === "subagent") {
                    t.subagents += Math.max(1, Array.isArray(args["Subagents"]) ? args["Subagents"].length : 1);
                }
                else if (name === "run_command") {
                    step.command = str(args["CommandLine"]).slice(0, 300);
                }
                steps.push(step);
            }
        }
        else {
            t.stamps.push(ts); // a tool result or bookkeeping step: activity, nothing more
        }
    }
    if (first)
        return { ok: true, parsed: { usage: undefined, steps: [] } }; // an empty log: nothing to count, the session is skipped
    return { ok: true, parsed: { usage: finishUsage(t, ANTIGRAVITY_UNSUPPORTED), steps } }; // the transcript stamps no version
}
export const antigravity = {
    id: "antigravity",
    hookInput(ev) {
        const name = str(ev["hookEventName"]);
        // Stop fires at the end of every execution loop; only a fully idle stop (nothing left running) counts as a turn
        const event = name === "SessionStart" ? "start" : name === "Stop" && ev["fullyIdle"] === true ? "turn" : undefined;
        const sid = str(ev["conversationId"]);
        if (!event || !SESSION_ID.test(sid))
            return undefined;
        return { event, sessionId: sid, cwd: str(ev["cwd"]).slice(0, 1024), transcriptPath: expandHome(str(ev["transcriptPath"]).slice(0, 2048)) };
    },
    defaultHome: (env) => join(env["HOME"] || env["USERPROFILE"] || "", ".gemini"),
    /** Only `brain/<conversation id>/.system_generated/logs/transcript.jsonl` inside one of Antigravity's app folders. */
    logAllowed: (path, toolHome, sessionId) => SESSION_ID.test(sessionId) && APP_DIRS.some((app) => path === join(toolHome, app, "brain", LOG_TAIL(sessionId)) && insideAndSmall(path, join(toolHome, app, "brain"))),
    locateLog(toolHome, sessionId) {
        if (!SESSION_ID.test(sessionId))
            return undefined;
        return APP_DIRS.map((app) => join(toolHome, app, "brain", LOG_TAIL(sessionId))).find((p) => existsSync(p));
    },
    parse: parseSteps,
    sessionEndHook: false,
    writesSummary: false,
    testedOnRealLogs: false,
    // The global hooks file every Antigravity surface reads (App, CLI, IDE); OnePeek Owl is one named group in it
    hookFile: {
        path: (toolHome) => join(toolHome, "config", "hooks.json"),
        installed: (toolHome) => APP_DIRS.some((app) => existsSync(join(toolHome, app))),
        ...namedGroup("onepeek-owl", { SessionStart: 5, Stop: 5 }),
    },
};
