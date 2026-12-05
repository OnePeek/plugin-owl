// Job id and project ref (LLD section 4c; contract JobWindow, ProjectRef, ProjectKey; decision 679).
import { createHash, createHmac } from "node:crypto";
import { canonicalize } from "../sign/jcs.js";

export type JobKind = "hourly" | "daily" | "past";
export interface JobWindow {
  from: string;
  to: string;
}

/**
 * Lowercase hex SHA-256 of RFC 8785 {account_ref, project_ref, kind, window}; hourly also hashes install_id (the accepted
 * hourly double). A past job from its second attempt on also hashes `attempt` (LLD 4e), so the server's dedupe lets it in.
 */
export function jobId(o: { account_ref: string; project_ref: string; kind: JobKind; window: JobWindow; install_id?: string; attempt?: number }): string {
  const base = { account_ref: o.account_ref, project_ref: o.project_ref, kind: o.kind, window: { from: o.window.from, to: o.window.to } };
  const doc = o.kind === "hourly" ? { ...base, install_id: o.install_id ?? "" } : o.kind === "past" && (o.attempt ?? 1) >= 2 ? { ...base, attempt: o.attempt } : base;
  return createHash("sha256").update(canonicalize(doc), "utf8").digest("hex");
}

/**
 * The normalised origin URL: scheme, user and password, a trailing `.git` and `/` removed; host lowercased; `git@host:path`
 * written as `host/path`.
 */
export function normaliseOrigin(url: string): string {
  let u = url.trim();
  const scp = /^(?:[^@/\s]+@)?([^:/\s]+):(?!\/)(.+)$/.exec(u); // git@host:path (no scheme)
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u) && scp) u = `${scp[1]}/${scp[2]}`;
  else u = u.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^@/]*@/, "");
  for (let prev = ""; prev !== u; ) {
    prev = u;
    u = u.replace(/\/+$/, "").replace(/\.git$/i, "");
  }
  const slash = u.indexOf("/");
  return slash < 0 ? u.toLowerCase() : u.slice(0, slash).toLowerCase() + u.slice(slash);
}

/** HMAC-SHA256, keyed with the person's project key (32 bytes, base64url), of the normalised origin or the repo root path. */
export function projectRef(projectKey: string, origin: string | undefined, rootPath: string): string {
  const key = Buffer.from(projectKey, "base64url");
  return createHmac("sha256", key).update(origin ? normaliseOrigin(origin) : rootPath, "utf8").digest("hex");
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const midnight = (date: string): number => Date.parse(`${date}T00:00:00Z`);

/** Hourly: the server-clock hour that holds `serverNow` (F20: never the laptop clock). */
export function hourlyWindow(serverNow: number): JobWindow {
  const from = Math.floor(serverNow / HOUR) * HOUR;
  return { from: iso(from), to: iso(from + HOUR) };
}

/** Daily: from the day after `lastDailyDate` (or the inclusion day) to 00:00 of `serverDate`; undefined when nothing is uncovered. */
export function dailyWindow(serverDate: string, lastDailyDate: string | null, inclusionDate: string): JobWindow | undefined {
  const from = lastDailyDate ? midnight(lastDailyDate) + DAY : midnight(inclusionDate);
  const to = midnight(serverDate);
  return from < to ? { from: iso(from), to: iso(to) } : undefined;
}

/** The start of a past window: the whole history (LLD 4e). */
export const HISTORY_START = "1970-01-01T00:00:00Z";

/** Past: the whole history before the project was included (from 1970-01-01 to 00:00 of the inclusion day). */
export function pastWindow(inclusionDate: string): JobWindow {
  return { from: HISTORY_START, to: iso(midnight(inclusionDate)) };
}
