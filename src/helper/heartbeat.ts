// The heartbeat (LLD section 4c "Heartbeat and device status") and the helper's plain, content-free state files:
// - clock.json: the server clock's offset, from the last answer; every job window uses it (F20), never the laptop clock.
// - heartbeat.json: when the last one went and when the next may go (every 15 minutes while hooks fire; 429 waits).
// - status.json: the last heartbeat body with its projects (keyed refs and counts, never a label), which the hooks,
//   /onepeek-owl:status and owl_status read (no key store, no network).
import { join } from "node:path";
import { HELPER } from "../config.js";
import { ENDED, OPEN, type Job } from "../jobs/states.js";
import type { ProblemReason } from "../reasons.js";
import { readJson, writeJsonPrivate } from "../state/store.js";
import type { HeartbeatBody } from "./ports.js";

const DAY = 24 * 3_600_000;

export class ServerClock {
  constructor(private readonly file: string, private readonly local: () => number = Date.now) {}

  static in(helperDir: string, local?: () => number): ServerClock {
    return new ServerClock(join(helperDir, "clock.json"), local);
  }

  /** Known once a heartbeat answered. */
  known(): boolean {
    return typeof readJson<{ offset_ms?: number }>(this.file, {}).offset_ms === "number";
  }

  now(): number {
    return this.local() + (readJson<{ offset_ms?: number }>(this.file, {}).offset_ms ?? 0);
  }

  date(): string {
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  /** From the answer's `server_time`, taken when it arrived. */
  set(serverTime: string): void {
    const t = Date.parse(serverTime);
    if (Number.isFinite(t)) writeJsonPrivate(this.file, { offset_ms: t - this.local() });
  }
}

/** When a heartbeat may go: at session start, or 15 minutes after the last one, and never before a 429's Retry-After. */
export class HeartbeatTimer {
  constructor(private readonly file: string) {}

  static in(helperDir: string): HeartbeatTimer {
    return new HeartbeatTimer(join(helperDir, "heartbeat.json"));
  }

  private read(): { sent_at?: number; wait_until?: number } {
    return readJson(this.file, {});
  }

  due(now: number, sessionStart: boolean): boolean {
    const r = this.read();
    if (r.wait_until !== undefined && now < r.wait_until) return false;
    return sessionStart || r.sent_at === undefined || now - r.sent_at >= HELPER.heartbeatEveryMs;
  }

  sent(now: number): void {
    writeJsonPrivate(this.file, { sent_at: now });
  }

  waitUntil(at: number): void {
    writeJsonPrivate(this.file, { ...this.read(), wait_until: at });
  }
}

export interface StatusInput {
  jobs: Job[];
  waitingReview: number;
  paused: boolean;
  problem?: ProblemReason;
  pluginVersion: string;
  /** Server clock. */
  now: number;
  nextHourlyAt?: string;
}

/** The earliest of the next hourly ask and the next daily run (an open daily job's next try, else the next server day). */
export function nextInsightAt(s: StatusInput): string | undefined {
  const tries = s.jobs.filter((j) => j.kind === "daily" && OPEN.has(j.state)).map((j) => Math.max(Date.parse(j.next_try), s.now));
  const daily = tries.length ? Math.min(...tries) : (Math.floor(s.now / DAY) + 1) * DAY;
  const hourly = s.nextHourlyAt ? Date.parse(s.nextHourlyAt) : Number.POSITIVE_INFINITY;
  const at = Math.min(daily, hourly);
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

/** HeartbeatRequest: state and counts only. Problem wins over paused (a paused device with a broken key still says so). */
export function heartbeatBody(s: StatusInput): HeartbeatBody {
  const recent = (j: Job): boolean => j.ended_at !== undefined && s.now - Date.parse(j.ended_at) <= HELPER.keepMs;
  const gaveUp = s.jobs.filter((j) => (j.state === "gave_up" || (ENDED.has(j.state) && j.outcome === "gave_up")) && recent(j)).length;
  const state = s.problem ? "problem" : s.paused ? "paused" : "working";
  const next = state === "working" ? nextInsightAt(s) : undefined;
  return {
    state,
    ...(s.problem ? { reason: s.problem } : {}),
    plugin_version: s.pluginVersion,
    ...(next ? { next_insight_at: next } : {}),
    due_jobs: s.jobs.filter((j) => OPEN.has(j.state)).length,
    gave_up_jobs: gaveUp,
    waiting_review: s.waitingReview,
  };
}

/** The plain status file the hooks read. */
export const statusFile = (helperDir: string): string => join(helperDir, "status.json");
export function writeStatus(helperDir: string, body: HeartbeatBody, at: number): void {
  writeJsonPrivate(statusFile(helperDir), { ...body, at: new Date(at).toISOString() });
}
