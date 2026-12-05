// The Claude Code adapter: its hook input, and where its settings and plug-in list are. It never opens a session log.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { matcherGroups, type HookGroup } from "../hookfiles.js";
import { PLUGIN_NAME } from "../../words/commands.js";
import type { Adapter, HookInput } from "../types.js";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const EVENTS: Record<string, HookInput["event"]> = { SessionStart: "start", Stop: "turn", PreCompact: "compact", SessionEnd: "end", UserPromptSubmit: "prompt" };

export const claudeCode: Adapter = {
  id: "claude_code",
  on: true,
  hookInput(ev) {
    const event = typeof ev["hook_event_name"] === "string" ? EVENTS[ev["hook_event_name"]] : undefined;
    const sid = typeof ev["session_id"] === "string" ? ev["session_id"] : "";
    if (!event || !ID.test(sid)) return undefined;
    return {
      event,
      sessionId: sid,
      cwd: typeof ev["cwd"] === "string" ? ev["cwd"].slice(0, 1024) : "",
    };
  },
  defaultHome: (env) => env["CLAUDE_CONFIG_DIR"] || join(env["HOME"] ?? "", ".claude"),
  autoConnect: { installedAt: (toolHome) => pluginInstalledAt(join(toolHome, "plugins", "installed_plugins.json")) },
  hookFile: {
    path: (toolHome) => join(toolHome, "settings.json"),
    installed: (toolHome) => existsSync(toolHome),
    ...matcherGroups(pluginHooks), // the plug-in's own hooks/hooks.json is the one list of events, matchers and timeouts
    ownPlugin: (toolHome) => pluginEnabled(join(toolHome, "settings.json")),
  },
};

/**
 * The events, matchers and timeouts of the plug-in's hooks/hooks.json (shipped in the package beside dist/), so hooks the
 * installer writes into settings.json are exactly the plug-in's. Read only when the installer writes, never in a hook.
 */
export function pluginHooks(file: URL | string = new URL("../../../../hooks/hooks.json", import.meta.url)): Record<string, HookGroup[]> {
  const doc = JSON.parse(readFileSync(file, "utf8")) as { hooks: Record<string, { matcher?: string; hooks: { timeout: number }[] }[]> };
  return Object.fromEntries(Object.entries(doc.hooks).map(([ev, groups]) => [ev, groups.map((g) => ({ ...(g.matcher === undefined ? {} : { matcher: g.matcher }), timeouts: g.hooks.map((h) => h.timeout) }))]));
}

/** The plug-in's name in `.claude-plugin/plugin.json`; Claude Code keys enabled plug-ins as `<name>@<marketplace>`. */
const PLUGIN = PLUGIN_NAME;

/** True when the user-level settings enable this env's plug-in (`onepeek-owl` in prod) from any marketplace. */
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
