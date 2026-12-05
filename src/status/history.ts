// The failure history (decision 624, RCA 3): the last 20 failures, code and time, kept in the controls file. A later success
// never wipes it; it only ends the "sends failing" state. Codes and times only, never text.
import type { Controls } from "../cli/ctx.js";

export interface Failure {
  code: string;
  at: number;
}

export const HISTORY_MAX = 20;

/** Failures of the sender's own steps (its store, its binding), not of a send: a later intake that works ends them. */
export const STEP_CODES: ReadonlySet<string> = new Set(["store_unreadable", "install_mismatch"]);

/** Notes one failure in `c` (the caller saves it). */
export function noteFailure(c: Controls, code: string, at: number): void {
  c.last_error = code;
  c.history = [...(c.history ?? []), { code, at }].slice(-HISTORY_MAX);
}

/** The newest failure that nothing after it has ended, or undefined. */
export function failing(c: Controls): Failure | undefined {
  const sent = c.last_send_at ?? 0;
  const steps = c.steps_ok_at ?? 0;
  const open = (c.history ?? []).filter((f) => f.at > (STEP_CODES.has(f.code) ? steps : sent));
  return open[open.length - 1];
}
