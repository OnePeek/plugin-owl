// The Claude Code adapter: its hooks (the onepeek-owl plug-in's hooks/hooks.json, or the user-level settings.json that setup
// writes when that plug-in is not enabled), its transcript under the projects folder, and the
// headless summary run (AIP-J7: `claude -p` with tools turned off). Claude Code gives every usage field.
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { matcherGroups } from "../hookfiles.js";
import type { Adapter, HookInput } from "../types.js";
import { parseTranscript } from "./transcript.js";

const MAX_LOG = 50 * 1024 * 1024;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const EVENTS: Record<string, HookInput["event"]> = { SessionStart: "start", Stop: "turn", PreCompact: "compact", SessionEnd: "end", UserPromptSubmit: "prompt" };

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
  autoConnect: { installedAt: (toolHome) => pluginInstalledAt(join(toolHome, "plugins", "installed_plugins.json")) },
  hookFile: {
    path: (toolHome) => join(toolHome, "settings.json"),
    installed: (toolHome) => existsSync(toolHome),
    ...matcherGroups({ SessionStart: 5, Stop: 5, PreCompact: 5, SessionEnd: 5 }),
    ownPlugin: (toolHome) => pluginEnabled(join(toolHome, "settings.json")),
  },
};

/** The plug-in's name in `.claude-plugin/plugin.json`; Claude Code keys enabled plug-ins as `<name>@<marketplace>`. */
const PLUGIN = "onepeek-owl";

/** True when the user-level settings enable the onepeek-owl plug-in from any marketplace. */
export function pluginEnabled(settingsFile: string): boolean {
  try {
    const v: unknown = JSON.parse(readFileSync(settingsFile, "utf8"));
    const on = v && typeof v === "object" ? (v as Record<string, unknown>)["enabledPlugins"] : undefined;
    if (!on || typeof on !== "object" || Array.isArray(on)) return false;
    return Object.entries(on as Record<string, unknown>).some(([k, x]) => x === true && (k === PLUGIN || k.startsWith(`${PLUGIN}@`)));
  } catch {
    return false;
  }
}

/** When the person last installed the plug-in. Claude Code keeps this time across updates and renews it on a reinstall. */
export function pluginInstalledAt(file: string): number | undefined {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as { plugins?: Record<string, { installedAt?: unknown }[]> };
    const times = Object.entries(v.plugins ?? {})
      .filter(([k]) => k.startsWith(`${PLUGIN}@`))
      .flatMap(([, xs]) => xs.map((x) => Date.parse(String(x.installedAt))))
      .filter((t) => Number.isFinite(t));
    return times.length > 0 ? Math.max(...times) : undefined;
  } catch {
    return undefined;
  }
}
