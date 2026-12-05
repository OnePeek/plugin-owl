import { readFileSync } from "node:fs";

/** Built in at release (rule: one destination host, published). `dist/build-info.json` is written by scripts/build.mjs. */
export interface BuildInfo {
  env: "local" | "preprod" | "prod";
  apiBase: string;
  /** The OnePeek web app host: the loopback sends the browser on to its done page (LLD §13). */
  webBase: string;
  pluginVersion: string;
}

const DEFAULT: BuildInfo = { env: "prod", apiBase: "https://api.onepeek.com", webBase: "https://api.onepeek.com", pluginVersion: "0.4.0" };

export function buildInfo(): BuildInfo {
  try {
    const j = JSON.parse(readFileSync(new URL("../build-info.json", import.meta.url), "utf8")) as Partial<BuildInfo>;
    return { env: j.env ?? DEFAULT.env, apiBase: j.apiBase ?? DEFAULT.apiBase, webBase: j.webBase ?? j.apiBase ?? DEFAULT.webBase, pluginVersion: j.pluginVersion ?? DEFAULT.pluginVersion };
  } catch {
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
  retryAfterMs: [HOUR, 6 * HOUR] as readonly number[],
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
} as const;
