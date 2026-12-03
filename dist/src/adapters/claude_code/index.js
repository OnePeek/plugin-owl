// The Claude Code adapter: its hook input, and where its settings and plug-in list are. It never opens a session log.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { matcherGroups } from "../hookfiles.js";
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const EVENTS = { SessionStart: "start", Stop: "turn", PreCompact: "compact", SessionEnd: "end", UserPromptSubmit: "prompt" };
export const claudeCode = {
    id: "claude_code",
    on: true,
    hookInput(ev) {
        const event = typeof ev["hook_event_name"] === "string" ? EVENTS[ev["hook_event_name"]] : undefined;
        const sid = typeof ev["session_id"] === "string" ? ev["session_id"] : "";
        if (!event || !ID.test(sid))
            return undefined;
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
        ...matcherGroups({ SessionStart: 5, Stop: 5, PreCompact: 5, SessionEnd: 5 }),
        ownPlugin: (toolHome) => pluginEnabled(join(toolHome, "settings.json")),
    },
};
/** The plug-in's name in `.claude-plugin/plugin.json`; Claude Code keys enabled plug-ins as `<name>@<marketplace>`. */
const PLUGIN = "onepeek-owl";
/** True when the user-level settings enable the onepeek-owl plug-in from any marketplace. */
export function pluginEnabled(settingsFile) {
    try {
        const v = JSON.parse(readFileSync(settingsFile, "utf8"));
        const on = v && typeof v === "object" ? v["enabledPlugins"] : undefined;
        if (!on || typeof on !== "object" || Array.isArray(on))
            return false;
        return Object.entries(on).some(([k, x]) => x === true && (k === PLUGIN || k.startsWith(`${PLUGIN}@`)));
    }
    catch {
        return false;
    }
}
/** When the person last installed the plug-in. Claude Code keeps this time across updates and renews it on a reinstall. */
export function pluginInstalledAt(file) {
    try {
        const v = JSON.parse(readFileSync(file, "utf8"));
        const times = Object.entries(v.plugins ?? {})
            .filter(([k]) => k.startsWith(`${PLUGIN}@`))
            .flatMap(([, xs]) => xs.map((x) => Date.parse(String(x.installedAt))))
            .filter((t) => Number.isFinite(t));
        return times.length > 0 ? Math.max(...times) : undefined;
    }
    catch {
        return undefined;
    }
}
