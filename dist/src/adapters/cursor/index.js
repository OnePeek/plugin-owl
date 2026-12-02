// The Cursor adapter (decision 196, spec 9.2): user hooks in ~/.cursor/hooks.json; the transcript at
// ~/.cursor/projects/<project>/agent-transcripts/<conversation id>/<conversation id>.jsonl (or `<id>.jsonl` directly under
// agent-transcripts), named by the hook's `transcript_path` (null when transcripts are off: then it is found by id).
// Usage only (AIP-J7).
//
// The transcript lines are `{role, message: {content: [{type, text}]}}` and carry NO timestamps and NO models, so times,
// active time, turns and models come from Cursor's own hook events, which the core queues with the time they fired
// (`HookEvent`): sessionStart, stop (one agent loop ended: a turn, with the composer's model), preCompact, sessionEnd.
// Prompts come from the transcript's user lines; tool calls from `tool_use` blocks when a Cursor version writes them.
//
// UNTESTED on real sessions of a pinned version: the hook input is from cursor.com/docs/hooks (common fields
// conversation_id, model, model_id, hook_event_name, workspace_roots, transcript_path; sessionStart/sessionEnd add
// session_id); the transcript shape is the one local transcript seen on the build machine (keys only, text not read).
// A log whose first line has no string `role` and `message.content` list is refused as `unsupported_format`.
// `user_email`, which every Cursor hook input carries, is never read (AIP-J5).
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { cleanModel, finishUsage, insideAndSmall, newTally, SESSION_ID } from "../measure.js";
import { flatLists } from "../hookfiles.js";
/**
 * Shell hooks give no exit code and the transcript holds no edits, so lines, tests and builds are not measured; a
 * sub-agent's work is in its own transcript, so sub-agents are not counted either.
 */
export const CURSOR_UNSUPPORTED = ["ai_lines_added", "ai_lines_removed", "tests", "builds", "subagents_used"];
const EVENTS = { sessionStart: "start", stop: "turn", preCompact: "compact", sessionEnd: "end" };
export function cursorToolKind(name) {
    if (name === "MCP" || name.startsWith("mcp_") || name.startsWith("mcp:") || name.startsWith("MCP:"))
        return "mcp";
    switch (name) {
        case "Read":
        case "read_file":
            return "read";
        case "Edit":
        case "StrReplace":
        case "MultiEdit":
        case "Delete":
        case "edit_file":
        case "search_replace":
            return "edit";
        case "Write":
        case "write":
            return "write";
        case "Shell":
        case "run_terminal_cmd":
            return "shell";
        case "Grep":
        case "Glob":
        case "LS":
        case "SemanticSearch":
        case "codebase_search":
        case "grep_search":
        case "file_search":
        case "list_dir":
            return "search";
        case "WebSearch":
        case "WebFetch":
        case "web_search":
            return "web";
        case "Task":
            return "subagent";
        default:
            return "other";
    }
}
const str = (v) => (typeof v === "string" ? v : "");
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
export function parseTranscript(raw, hooks = []) {
    const t = newTally();
    const steps = [];
    const times = hooks.map((h) => h.ts).filter((ts) => Number.isFinite(ts) && ts > 1e12);
    const at = times[0] ?? 0; // the transcript has no times: steps carry the session's first hook time (no summary is written)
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
        const content = obj(d["message"])["content"];
        if (typeof d["role"] !== "string" || !Array.isArray(content)) {
            if (first)
                return { ok: false, reason: "unsupported_format" };
            continue;
        }
        first = false;
        const blocks = content.map(obj);
        const text = blocks.filter((b) => b["type"] === "text").map((b) => str(b["text"])).join("\n");
        if (d["role"] === "user") {
            if (text.trim() === "")
                continue;
            t.prompts++;
            steps.push({ kind: "prompt", ts: at, text });
        }
        else if (d["role"] === "assistant") {
            if (text.trim() !== "")
                steps.push({ kind: "reply", ts: at, text });
            for (const b of blocks) {
                if (b["type"] !== "tool_use")
                    continue;
                const name = str(b["name"]);
                if (name === "")
                    continue;
                t.calls[cursorToolKind(name)]++;
                steps.push({ kind: "tool", ts: at, name, target: "" });
            }
        }
    }
    if (first)
        return { ok: true, parsed: { usage: undefined, steps: [] } }; // an empty log: nothing to count, the session is skipped
    t.stamps.push(...times);
    for (const h of hooks) {
        if (h.event !== "turn")
            continue;
        t.turns++;
        const model = cleanModel(h.model);
        if (model)
            t.models.set(model, (t.models.get(model) ?? 0) + 1);
    }
    // No hook time at all (a queue from before hook events were kept): no times to measure from, so nothing is guessed
    return { ok: true, parsed: { usage: finishUsage(t, CURSOR_UNSUPPORTED), steps } };
}
const TRANSCRIPTS = "agent-transcripts";
export const cursor = {
    id: "cursor",
    hookInput(ev) {
        const event = EVENTS[str(ev["hook_event_name"])];
        // sessionStart and sessionEnd name the session `session_id` (the same value as conversation_id); the others only
        // conversation_id
        const sid = str(ev["conversation_id"]) || str(ev["session_id"]);
        if (!event || !SESSION_ID.test(sid))
            return undefined;
        if (ev["is_background_agent"] === true)
            return undefined; // a cloud agent's work is not this device's session
        const roots = Array.isArray(ev["workspace_roots"]) ? ev["workspace_roots"] : [];
        const cwd = str(ev["cwd"]) || str(roots[0]);
        const model = event === "turn" ? (cleanModel(ev["model_id"]) ?? cleanModel(ev["model"])) : undefined;
        return { event, sessionId: sid, cwd: cwd.slice(0, 1024), transcriptPath: str(ev["transcript_path"]).slice(0, 2048), ...(model ? { model } : {}) };
    },
    defaultHome: (env) => join(env["HOME"] || env["USERPROFILE"] || "", ".cursor"),
    /** Only `projects/<project>/agent-transcripts/[<id>/]<id>.jsonl` inside Cursor's own folder, at most 50 MB. */
    logAllowed(path, toolHome, sessionId) {
        if (!SESSION_ID.test(sessionId) || basename(path) !== `${sessionId}.jsonl`)
            return false;
        const dir = dirname(path);
        const transcripts = basename(dir) === sessionId ? dirname(dir) : dir;
        if (basename(transcripts) !== TRANSCRIPTS || dirname(dirname(transcripts)) !== join(toolHome, "projects"))
            return false;
        return insideAndSmall(path, join(toolHome, "projects"));
    },
    locateLog(toolHome, sessionId) {
        if (!SESSION_ID.test(sessionId))
            return undefined;
        let projects;
        try {
            projects = readdirSync(join(toolHome, "projects"));
        }
        catch {
            return undefined;
        }
        for (const p of projects) {
            const dir = join(toolHome, "projects", p, TRANSCRIPTS);
            for (const candidate of [join(dir, sessionId, `${sessionId}.jsonl`), join(dir, `${sessionId}.jsonl`)]) {
                if (insideAndSmall(candidate, join(toolHome, "projects")))
                    return candidate;
            }
        }
        return undefined;
    },
    parse: parseTranscript,
    sessionEndHook: true,
    writesSummary: false,
    testedOnRealLogs: false,
    hookFile: {
        path: (toolHome) => join(toolHome, "hooks.json"),
        installed: (toolHome) => existsSync(toolHome),
        ...flatLists(Object.keys(EVENTS), (cmd) => ({ command: cmd.sh, timeout: 5 })),
        trustHint: "Cursor reloads hooks.json on save; if the hooks do not show in its Hooks tab, restart Cursor.",
    },
};
