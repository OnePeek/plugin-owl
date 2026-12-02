// The Claude Code adapter: its hooks (plug-in manifest, hooks/hooks.json), its transcript under the projects folder, and the
// headless summary run (AIP-J7: `claude -p` with tools turned off). Claude Code gives every usage field.
import { realpathSync, statSync } from "node:fs";
import { basename, join, sep } from "node:path";
import type { Adapter, HookInput } from "../types.js";
import { parseTranscript } from "./transcript.js";

const MAX_LOG = 50 * 1024 * 1024;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const EVENTS: Record<string, HookInput["event"]> = { SessionStart: "start", Stop: "turn", PreCompact: "compact", SessionEnd: "end" };

export const claudeCode: Adapter = {
  id: "claude_code",
  hookInput(ev) {
    const event = typeof ev["hook_event_name"] === "string" ? EVENTS[ev["hook_event_name"]] : undefined;
    const sid = typeof ev["session_id"] === "string" ? ev["session_id"] : "";
    if (!event || !ID.test(sid)) return undefined;
    return {
      event,
      sessionId: sid,
      cwd: typeof ev["cwd"] === "string" ? ev["cwd"].slice(0, 1024) : "",
      transcriptPath: typeof ev["transcript_path"] === "string" ? ev["transcript_path"].slice(0, 2048) : "",
    };
  },
  defaultHome: (env) => env["CLAUDE_CONFIG_DIR"] || join(env["HOME"] ?? "", ".claude"),
  /** Only `<session_id>.jsonl` inside Claude Code's own projects folder (as Claude Code names it), at most 50 MB. */
  logAllowed(path, toolHome, sessionId) {
    try {
      if (!path.endsWith(".jsonl") || basename(path) !== `${sessionId}.jsonl`) return false;
      const real = realpathSync(path);
      const root = realpathSync(join(toolHome, "projects")) + sep;
      return real.startsWith(root) && statSync(real).size <= MAX_LOG;
    } catch {
      return false;
    }
  },
  locateLog: () => undefined, // the hook always names the transcript
  parse: (raw) => ({ ok: true, parsed: parseTranscript(raw) }),
  sessionEndHook: true,
  writesSummary: true,
  testedOnRealLogs: true,
};
