import { readFileSync } from "node:fs";
const DEFAULT = { env: "prod", apiBase: "https://api.onepeek.com", webBase: "https://api.onepeek.com", pluginVersion: "0.4.2" };
export const IDENTITIES = {
    prod: { marketplace: "onepeek", pluginName: "onepeek-owl", dataDir: "worklog", keyService: "onepeek-worklog" },
    preprod: { marketplace: "onepeek-preprod", pluginName: "onepeek-owl-preprod", dataDir: "worklog-preprod", keyService: "onepeek-worklog-preprod" },
    local: { marketplace: "onepeek-local", pluginName: "onepeek-owl-local", dataDir: "worklog-local", keyService: "onepeek-worklog-local" },
};
/** This build's identity (an unknown env is prod's: build.mjs refuses one, so only a hand-edited file gets here). */
export function identity(env = buildInfo().env) {
    return IDENTITIES[env] ?? IDENTITIES.prod;
}
/** Prod's names in one shipped text file (skill, hook, manifest, README) turned into `env`'s; prod's text is returned as is. */
export function renameForEnv(text, env) {
    const id = IDENTITIES[env];
    return text
        .replaceAll("onepeek-owl@onepeek", `${id.pluginName}@${id.marketplace}`)
        .replace(new RegExp("onepeek-owl(?![-\\w])", "g"), id.pluginName)
        .replace(/\.onepeek\/worklog(?![-\w])/g, `.onepeek/${id.dataDir}`);
}
/** True when `text` still names prod's plug-in or data folder (an assembled non-prod build must not). */
export const namesProd = (text) => new RegExp("onepeek-owl(?![-\\w])|\\.onepeek/worklog(?![-\\w])").test(text);
export function buildInfo() {
    try {
        const j = JSON.parse(readFileSync(new URL("../build-info.json", import.meta.url), "utf8"));
        return { env: j.env ?? DEFAULT.env, apiBase: j.apiBase ?? DEFAULT.apiBase, webBase: j.webBase ?? j.apiBase ?? DEFAULT.webBase, pluginVersion: j.pluginVersion ?? DEFAULT.pluginVersion };
    }
    catch {
        return DEFAULT;
    }
}
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/**
 * Owl v3 helper limits (LLD section 4c; decision 688), in one place. Times are milliseconds. The server enforces the same
 * caps on stored reports (HeartbeatResponse.jobs_today); these are the device's own.
 */
export const HELPER = {
    /** Background runs started per machine per server day, by kind (R6). */
    runsPerDay: { daily: 5, past: 5 },
    /** Waits after a failed run: first run + 3 retries (1 h, 6 h, next server day), then gave_up attempts_exhausted. */
    retryAfterMs: [HOUR, 6 * HOUR],
    maxRuns: 4,
    /** A helper lock untouched this long, or whose pid is dead, is stale (F7). */
    lockStaleMs: 30 * MINUTE,
    /** Heartbeats while hooks fire: at most this far apart (LLD 4e: `min(cadence, 15 min)`). */
    heartbeatEveryMs: 15 * MINUTE,
    /** The helper's cadence (LLD 4e): the server's `insight_interval_seconds`, at least 300 s; 1800 s when absent. */
    cadenceMinS: 300,
    cadenceDefaultS: 1800,
    /** Ended jobs and review-waiting items are kept this long. */
    keepMs: 7 * 24 * HOUR,
};
