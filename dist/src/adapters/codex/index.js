// The Codex adapter (decision 196, spec 9.2): hooks in ~/.codex/hooks.json, the session's rollout log under
// ~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<session id>.jsonl. Usage only: `codex exec` always keeps a shell tool, so it
// has no tool-free headless mode and writes no summary (AIP-J7).
//
// UNTESTED on real logs: built from the documented rollout shape (one `{timestamp, type, payload}` per line, a
// `session_meta` line first; types session_meta, turn_context, response_item, event_msg). The rollout is not a stable
// interface: a log that does not start with `session_meta` is refused as `unsupported_format`, never guessed at.
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { cleanModel, cleanVersion, commandKind, finishUsage, insideAndSmall, newTally, patchDelta, SESSION_ID, stamp } from "../measure.js";
import { matcherGroups } from "../hookfiles.js";
const EVENTS = { SessionStart: "start", Stop: "turn", SessionEnd: "end" };
/** Codex's rollout carries no subagent runs. */
export const CODEX_UNSUPPORTED = ["subagents_used"];
const LOOKBACK_DAYS = 14;
export function codexToolKind(name) {
    if (name.includes("__"))
        return "mcp"; // MCP tools are named <server>__<tool>
    switch (name) {
        case "shell":
        case "shell_command":
        case "exec_command":
        case "local_shell":
        case "write_stdin":
            return "shell";
        case "apply_patch":
            return "edit";
        case "view_image":
            return "read";
        case "web_search":
            return "web";
        default:
            return "other";
    }
}
const str = (v) => (typeof v === "string" ? v : "");
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
function jsonObj(s) {
    if (typeof s !== "string")
        return obj(s);
    try {
        return obj(JSON.parse(s));
    }
    catch {
        return {};
    }
}
function commandOf(args) {
    const c = args["command"] ?? args["cmd"];
    if (Array.isArray(c))
        return c.filter((x) => typeof x === "string").join(" ");
    return str(c);
}
/** The exit code in a tool output: `Exit code: N` text, or `{metadata: {exit_code: N}}`. Undefined when not stated. */
export function exitCodeOf(output) {
    const text = typeof output === "string" ? output : "";
    const m = /^Exit code: (-?\d+)/m.exec(text);
    if (m)
        return Number(m[1]);
    const meta = obj(jsonObj(output)["metadata"]);
    return typeof meta["exit_code"] === "number" ? meta["exit_code"] : undefined;
}
export function parseRollout(raw) {
    const t = newTally();
    const steps = [];
    const pending = new Map();
    let model = "";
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
        const p = obj(d["payload"]);
        if (first) {
            // AIP-J4: the documented shape starts with session_meta; anything else is a format this adapter does not know
            if (type !== "session_meta" || str(p["id"]) === "" || !Number.isFinite(stamp(d["timestamp"])))
                return { ok: false, reason: "unsupported_format" };
            version = cleanVersion(p["cli_version"]);
            first = false;
            continue;
        }
        const ts = stamp(d["timestamp"]);
        if (!Number.isFinite(ts))
            continue;
        if (type === "turn_context") {
            model = str(p["model"]);
            continue;
        }
        if (type === "event_msg") {
            const kind = str(p["type"]);
            if (kind === "user_message" && str(p["message"]).trim() !== "") {
                t.prompts++;
                t.stamps.push(ts);
                steps.push({ kind: "prompt", ts, text: str(p["message"]) });
            }
            else if (kind === "token_count" && p["info"] && typeof p["info"] === "object") {
                t.turns++; // one model response
                const m = cleanModel(model);
                if (m)
                    t.models.set(m, (t.models.get(m) ?? 0) + 1);
            }
            continue;
        }
        if (type !== "response_item")
            continue;
        t.stamps.push(ts);
        const item = str(p["type"]);
        if (item === "message" && p["role"] === "assistant") {
            const text = (Array.isArray(p["content"]) ? p["content"] : []).map((b) => (obj(b)["type"] === "output_text" ? str(obj(b)["text"]) : "")).join("\n");
            if (text.trim() !== "")
                steps.push({ kind: "reply", ts, text });
        }
        else if (item === "function_call" || item === "custom_tool_call" || item === "local_shell_call") {
            const name = item === "local_shell_call" ? "local_shell" : str(p["name"]);
            if (name === "")
                continue;
            const args = item === "function_call" ? jsonObj(p["arguments"]) : item === "local_shell_call" ? obj(p["action"]) : { input: p["input"] };
            const kind = codexToolKind(name);
            t.calls[kind]++;
            const step = { kind: "tool", ts, name, target: "" };
            let counts;
            if (name === "apply_patch") {
                const dl = patchDelta(args["input"] ?? args["patch"]);
                t.added += dl.added;
                t.removed += dl.removed;
                step.added = dl.added;
                step.removed = dl.removed;
            }
            else if (kind === "shell") {
                const cmd = commandOf(args);
                step.command = cmd.slice(0, 300);
                counts = commandKind(cmd);
                if (counts)
                    t[counts].runs++;
            }
            const id = str(p["call_id"]);
            if (id)
                pending.set(id, { step, ...(counts ? { counts } : {}) });
            steps.push(step);
        }
        else if (item === "function_call_output" || item === "custom_tool_call_output") {
            const hit = pending.get(str(p["call_id"]));
            if (!hit)
                continue;
            pending.delete(str(p["call_id"]));
            const code = exitCodeOf(p["output"]);
            if (code === undefined)
                continue; // not stated: neither passed nor failed
            hit.step.ok = code === 0;
            if (hit.counts)
                t[hit.counts][code === 0 ? "passed" : "failed"]++;
        }
        else if (item === "web_search_call") {
            t.calls.web++;
        }
    }
    if (first)
        return { ok: true, parsed: { usage: undefined, steps: [] } }; // an empty log: nothing to count, the session is skipped
    return { ok: true, parsed: { usage: finishUsage(t, CODEX_UNSUPPORTED), steps, ...(version ? { version } : {}) } };
}
/** Only `rollout-<time>-<session id>.jsonl` inside Codex's own sessions folder, at most 50 MB. */
function rolloutName(name, sessionId) {
    return name.startsWith("rollout-") && name.endsWith(`-${sessionId}.jsonl`);
}
export const codex = {
    id: "codex",
    hookInput(ev) {
        const event = typeof ev["hook_event_name"] === "string" ? EVENTS[ev["hook_event_name"]] : undefined;
        const sid = str(ev["session_id"]);
        if (!event || !SESSION_ID.test(sid))
            return undefined;
        return { event, sessionId: sid, cwd: str(ev["cwd"]).slice(0, 1024), transcriptPath: str(ev["transcript_path"]).slice(0, 2048) };
    },
    defaultHome: (env) => join(env["HOME"] || env["USERPROFILE"] || "", ".codex"),
    logAllowed: (path, toolHome, sessionId) => SESSION_ID.test(sessionId) && rolloutName(basename(path), sessionId) && insideAndSmall(path, join(toolHome, "sessions")),
    /** The hook's transcript_path may be null: look through the last two weeks of dated folders for this session's rollout. */
    locateLog(toolHome, sessionId) {
        if (!SESSION_ID.test(sessionId))
            return undefined;
        const ls = (d) => {
            try {
                return readdirSync(d).sort().reverse();
            }
            catch {
                return [];
            }
        };
        const root = join(toolHome, "sessions");
        let days = 0;
        for (const y of ls(root).filter((n) => /^\d{4}$/.test(n)))
            for (const m of ls(join(root, y)).filter((n) => /^\d{2}$/.test(n)))
                for (const d of ls(join(root, y, m)).filter((n) => /^\d{2}$/.test(n))) {
                    if (days++ >= LOOKBACK_DAYS)
                        return undefined;
                    const hit = ls(join(root, y, m, d)).find((n) => rolloutName(n, sessionId));
                    if (hit)
                        return join(root, y, m, d, hit);
                }
        return undefined;
    },
    parse: parseRollout,
    sessionEndHook: true,
    writesSummary: false,
    testedOnRealLogs: false,
    // SessionEnd allows at most 3 s (1 s default): the hook only enqueues
    hookFile: {
        path: (toolHome) => join(toolHome, "hooks.json"),
        installed: (toolHome) => existsSync(toolHome),
        ...matcherGroups({ SessionStart: 5, Stop: 5, SessionEnd: 3 }),
        trustHint: "Codex runs a new hook only after you trust it: open Codex and run /hooks, then trust the OnePeek Owl hooks.",
    },
};
