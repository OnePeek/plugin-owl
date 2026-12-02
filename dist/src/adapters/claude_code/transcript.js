import { checkText } from "../../clean/filter.js";
import { BUILD_RE, lineDelta, lines, TEST_RE } from "../measure.js";
export { lineDelta };
// The Claude Code adapter's reader. Measured signals (rule A3): exact numbers computed by plugin code from Claude Code's own local transcript. Pure:
// text in, numbers out. No model is ever involved, and nothing here is a quote from the transcript.
const IDLE_CAP_MS = 300_000; // a gap longer than 5 minutes is the person away: it adds nothing to active time
export function toolKind(name) {
    if (name.startsWith("mcp__"))
        return "mcp";
    switch (name) {
        case "Read":
        case "NotebookRead":
            return "read";
        case "Edit":
        case "MultiEdit":
        case "NotebookEdit":
            return "edit";
        case "Write":
            return "write";
        case "Bash":
        case "BashOutput":
        case "KillShell":
        case "PowerShell":
            return "shell";
        case "Grep":
        case "Glob":
        case "LS":
            return "search";
        case "WebFetch":
        case "WebSearch":
            return "web";
        case "Task":
        case "Agent":
            return "subagent";
        default:
            return "other";
    }
}
function targetOf(name, input) {
    const pick = (k) => (typeof input[k] === "string" ? input[k] : "");
    switch (toolKind(name)) {
        case "read":
        case "edit":
        case "write":
            return pick("file_path") || pick("notebook_path") || pick("path");
        case "search":
            return pick("pattern") || pick("path");
        case "web":
            return pick("url") || pick("query");
        case "subagent":
            return pick("description");
        default:
            return "";
    }
}
function textOf(content) {
    if (typeof content === "string")
        return content;
    if (!Array.isArray(content))
        return "";
    return content
        .map((b) => (b && typeof b === "object" && b.type === "text" ? String(b.text ?? "") : ""))
        .join("\n");
}
function isSystemish(text) {
    const t = text.trimStart();
    return t.startsWith("<local-command") || t.startsWith("<command-") || t.startsWith("[Request interrupted") || t.startsWith("Caveat:") || t.startsWith("<system-reminder") || t.startsWith("<task-notification") || t.startsWith("<agent-message");
}
export function parseTranscript(raw) {
    const steps = [];
    const stamps = [];
    const calls = { read: 0, edit: 0, write: 0, shell: 0, search: 0, web: 0, mcp: 0, subagent: 0, other: 0 };
    const models = new Map();
    const seenMsg = new Set();
    const pendingTool = new Map();
    const kindOfCmd = new Map();
    const tests = { runs: 0, passed: 0, failed: 0 };
    const builds = { runs: 0, passed: 0, failed: 0 };
    let prompts = 0;
    let turns = 0;
    let added = 0;
    let removed = 0;
    let subagents = 0;
    let version;
    for (const line of raw.split("\n")) {
        if (line.length < 2)
            continue;
        let d;
        try {
            d = JSON.parse(line);
        }
        catch {
            continue;
        }
        if (version === undefined && typeof d["version"] === "string" && /^[0-9][0-9A-Za-z.+-]{0,31}$/.test(d["version"]))
            version = d["version"];
        const type = d["type"];
        if ((type !== "user" && type !== "assistant") || d["isSidechain"] === true)
            continue;
        const msg = d["message"];
        if (!msg)
            continue;
        const ts = typeof d["timestamp"] === "string" ? Date.parse(d["timestamp"]) : NaN;
        if (!Number.isFinite(ts))
            continue;
        stamps.push(ts);
        if (type === "user") {
            const blocks = Array.isArray(msg.content) ? msg.content : [];
            for (const b of blocks) {
                if (b["type"] !== "tool_result")
                    continue;
                const id = typeof b["tool_use_id"] === "string" ? b["tool_use_id"] : "";
                const st = pendingTool.get(id);
                if (!st)
                    continue;
                const isErr = b["is_error"] === true;
                st.ok = !isErr;
                const text = textOf(b["content"]);
                st.out = text.slice(0, 300);
                if (isErr)
                    st.note = text.slice(0, 400);
                const k = kindOfCmd.get(id);
                if (k) {
                    const c = k === "tests" ? tests : builds;
                    if (isErr)
                        c.failed++;
                    else
                        c.passed++;
                }
            }
            const text = textOf(msg.content);
            const onlyResults = blocks.length > 0 && blocks.every((b) => b["type"] === "tool_result");
            if (d["isMeta"] !== true && text.trim() !== "" && !isSystemish(text) && !onlyResults) {
                prompts++;
                steps.push({ kind: "prompt", ts, text });
            }
            continue;
        }
        const mid = typeof msg.id === "string" ? msg.id : "";
        if (mid !== "" && !seenMsg.has(mid)) {
            seenMsg.add(mid);
            turns++;
            const model = typeof msg.model === "string" ? msg.model : "";
            if (model !== "" && model !== "<synthetic>" && /^[A-Za-z0-9._:-]{1,64}$/.test(model) && checkText(model).length === 0)
                models.set(model, (models.get(model) ?? 0) + 1);
        }
        const blocks = Array.isArray(msg.content) ? msg.content : [];
        for (const b of blocks) {
            if (b["type"] === "text" && typeof b["text"] === "string" && b["text"].trim() !== "") {
                steps.push({ kind: "reply", ts, text: b["text"] });
            }
            else if (b["type"] === "tool_use" && typeof b["name"] === "string") {
                const name = b["name"];
                const input = (b["input"] && typeof b["input"] === "object" ? b["input"] : {});
                const kind = toolKind(name);
                calls[kind]++;
                if (kind === "subagent")
                    subagents++;
                const step = { kind: "tool", ts, name, target: targetOf(name, input) };
                const id = typeof b["id"] === "string" ? b["id"] : "";
                if (name === "Edit") {
                    const dl = lineDelta(input["old_string"], input["new_string"]);
                    added += dl.added;
                    removed += dl.removed;
                    step.added = dl.added;
                    step.removed = dl.removed;
                }
                else if (name === "MultiEdit" && Array.isArray(input["edits"])) {
                    for (const e of input["edits"]) {
                        const dl = lineDelta(e["old_string"], e["new_string"]);
                        added += dl.added;
                        removed += dl.removed;
                    }
                }
                else if (name === "Write") {
                    const n = lines(input["content"]).length;
                    added += n;
                    step.added = n;
                }
                else if (name === "NotebookEdit") {
                    added += lines(input["new_source"]).length;
                }
                else if (kind === "shell" && typeof input["command"] === "string") {
                    const cmd = input["command"];
                    step.command = cmd.slice(0, 300);
                    if (TEST_RE.test(cmd)) {
                        tests.runs++;
                        if (id)
                            kindOfCmd.set(id, "tests");
                    }
                    else if (BUILD_RE.test(cmd)) {
                        builds.runs++;
                        if (id)
                            kindOfCmd.set(id, "builds");
                    }
                }
                if (id)
                    pendingTool.set(id, step);
                steps.push(step);
            }
        }
    }
    if (stamps.length === 0)
        return { usage: undefined, steps, ...(version ? { version } : {}) };
    stamps.sort((x, y) => x - y);
    let active = 0;
    for (let i = 1; i < stamps.length; i++) {
        const gap = stamps[i] - stamps[i - 1];
        if (gap <= IDLE_CAP_MS)
            active += gap;
    }
    const clamp = (c) => {
        const passed = Math.min(c.passed, c.runs);
        return { runs: c.runs, passed, failed: Math.min(c.failed, c.runs - passed) };
    };
    const usage = {
        started_at_device: new Date(stamps[0]).toISOString(),
        ended_at_device: new Date(stamps[stamps.length - 1]).toISOString(),
        active_seconds: Math.min(86_400, Math.round(active / 1000)),
        prompt_count: Math.min(prompts, 100_000),
        turn_count: Math.min(turns, 100_000),
        ai_lines_added: Math.min(added, 10_000_000),
        ai_lines_removed: Math.min(removed, 10_000_000),
        tool_calls: calls,
        models: [...models.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([model_id, n]) => ({ model_id, turns: n })),
        tests: clamp(tests),
        builds: clamp(builds),
        subagents_used: Math.min(subagents, 10_000),
    };
    return { usage, steps, ...(version ? { version } : {}) };
}
