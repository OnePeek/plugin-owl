// Bounded cost (R6, decision 688): runs per machine per server day, and the retry schedule of one job.
// The device counts the runs it STARTED (a plain counter file per server day); the server counts STORED reports and
// returns them in the heartbeat. A run is allowed only under both, so deleting local files does not reset the caps.
import { join } from "node:path";
import { HELPER } from "../config.js";
import { readJson, writeJsonPrivate } from "../state/store.js";

export type RunKind = "daily" | "past";
export type Counts = Record<RunKind, number>;
export type StopReason = "claude_not_found" | "claude_signed_out" | "claude_usage_limit";

const DAY = 24 * 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * When a job runs next after `runs` failed runs ended at `now` (server clock): 1 h, then 6 h, then 00:00 of the next server
 * day. Undefined: the runs are used up (the job ends gave_up attempts_exhausted).
 */
export function nextTry(runs: number, now: number): string | undefined {
  if (runs >= HELPER.maxRuns) return undefined;
  const wait = HELPER.retryAfterMs[runs - 1];
  return iso(wait !== undefined ? now + wait : (Math.floor(now / DAY) + 1) * DAY);
}

/** The device's counter of runs started today (server date). One small plain file; an older day reads as zero. */
export class RunCaps {
  constructor(private readonly file: string) {}

  static in(helperDir: string): RunCaps {
    return new RunCaps(join(helperDir, "runs.json"));
  }

  private read(serverDate: string): { date: string; daily: number; past: number; stop?: StopReason } {
    const c = readJson<{ date?: string; daily?: number; past?: number; stop?: StopReason }>(this.file, {});
    return c.date === serverDate ? { date: serverDate, daily: c.daily ?? 0, past: c.past ?? 0, ...(c.stop ? { stop: c.stop } : {}) } : { date: serverDate, daily: 0, past: 0 };
  }

  started(serverDate: string): Counts {
    const { daily, past } = this.read(serverDate);
    return { daily, past };
  }

  /** F9: `claude` missing, signed out or at its usage limit stops new runs for the rest of the server day. */
  stop(reason: StopReason, serverDate: string): void {
    writeJsonPrivate(this.file, { ...this.read(serverDate), stop: reason });
  }

  stopped(serverDate: string): StopReason | undefined {
    return this.read(serverDate).stop;
  }

  /** Room for one more run of `kind`, given the server's count of stored reports today (summed over projects). */
  allows(kind: RunKind, serverDate: string, stored: Counts): boolean {
    return !this.stopped(serverDate) && Math.max(this.started(serverDate)[kind], stored[kind]) < HELPER.runsPerDay[kind];
  }

  /** Counted BEFORE the run starts: a run that crashes the helper is still counted. */
  count(kind: RunKind, serverDate: string): void {
    const c = this.read(serverDate);
    c[kind]++;
    writeJsonPrivate(this.file, c);
  }
}
