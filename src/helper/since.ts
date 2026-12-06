// What happened since the person's last interactive session (LLD 4e "Nudges"): counts only. The hook writes the session
// mark when it shows the session-start line; the helper counts from it into the status file. Plain, content-free files:
// - notes/session-mark.json `{at}`: the last session start that read the counts, on the SERVER clock (the hook adds the
//   offset the helper learned, ask/clock.ts), so it compares with the ledger's `ended_at` (server time) in one clock;
// - helper/insight-counts.json `{<job id>: n}`: how many insights each daily or past report the helper wrote carries.
// The hook loads this file, so it imports only types and the store.
import { join } from "node:path";
import { serverOffset } from "../ask/clock.js";
import type { Job } from "../jobs/states.js";
import { readJson, writeJsonPrivate } from "../state/store.js";

const markFile = (root: string): string => join(root, "notes", "session-mark.json");
const countsFile = (helperDir: string): string => join(helperDir, "insight-counts.json");
const HEX64 = /^[0-9a-f]{64}$/;

/** The last session mark (server-clock ms), if any. */
export function sessionMark(root: string): number | undefined {
  const v = readJson<{ at?: unknown }>(markFile(root), {}).at;
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

/** The hook, at an interactive session start: `deviceNow` is moved to the server clock before it is kept. */
export function setSessionMark(root: string, deviceNow: number): number {
  const at = deviceNow + serverOffset({ root });
  writeJsonPrivate(markFile(root), { at });
  return at;
}

function counts(helperDir: string): Record<string, number> {
  const v = readJson<Record<string, unknown>>(countsFile(helperDir), {});
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(v && typeof v === "object" ? v : {})) if (HEX64.test(k) && Number.isInteger(n) && (n as number) >= 0) out[k] = n as number;
  return out;
}

/** After the helper stored a report with insights for sending. */
export function noteInsights(helperDir: string, jobId: string, n: number): void {
  if (!HEX64.test(jobId) || n <= 0) return;
  writeJsonPrivate(countsFile(helperDir), { ...counts(helperDir), [jobId]: n });
}

/**
 * Insights of daily and past reports the server stored since the mark, and past jobs done since then. No mark yet: every
 * report still in the ledger counts. Counts of jobs no longer in the ledger go. `ended_at` and the mark are both server time.
 */
export function insightsSince(helperDir: string, jobs: readonly Job[], mark: number | undefined): { insights: number; pastDone: number } {
  const c = counts(helperDir);
  const ids = new Set(jobs.map((j) => j.id));
  const stale = Object.keys(c).filter((k) => !ids.has(k));
  if (stale.length > 0) {
    for (const k of stale) delete c[k];
    try {
      writeJsonPrivate(countsFile(helperDir), c);
    } catch {
      // only room is lost
    }
  }
  let insights = 0;
  let pastDone = 0;
  for (const j of jobs) {
    if (j.state !== "acked" || !j.ended_at || (mark !== undefined && Date.parse(j.ended_at) <= mark)) continue;
    insights += c[j.id] ?? 0;
    if (j.kind === "past") pastDone += 1;
  }
  return { insights, pastDone };
}
