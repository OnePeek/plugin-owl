// The failure history (decision 624, RCA 3): the last 20 failures, code and time, kept in the controls file. A later success
// never wipes it; it only ends the "sends failing" state. Codes, HTTP statuses and times only, never text.
import type { Controls } from "../cli/ctx.js";

export interface Failure {
  code: string;
  at: number;
  /** The HTTP status of a failed server call, next to its reason code (none for a network failure or a step). */
  status?: number;
}

export const HISTORY_MAX = 20;

/** Failures of the sender's own steps (its store, its binding), not of a send: a later intake that works ends them. */
export const STEP_CODES: ReadonlySet<string> = new Set(["store_unreadable", "install_mismatch"]);

/** Notes one failure in `c` (the caller saves it): the reason code and, for a server call, its HTTP status. */
export function noteFailure(c: Controls, code: string, at: number, status?: number): void {
  c.last_error = code;
  const http = typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : {};
  c.history = [...(c.history ?? []), { code, at, ...http }].slice(-HISTORY_MAX);
}

/** The newest failure that nothing after it has ended, or undefined. */
export function failing(c: Controls): Failure | undefined {
  const sent = c.last_send_at ?? 0;
  const steps = c.steps_ok_at ?? 0;
  const open = (c.history ?? []).filter((f) => f.at > (STEP_CODES.has(f.code) ? steps : sent));
  return open[open.length - 1];
}
