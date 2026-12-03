// The hourly rule (60 minutes and 3 finished turns, LLD 4c) for tests whose subject is something else: the chat gets a
// first event two hours back and three finished turns just before `now`, by Stop events Owl itself blocked (no ask).
import { onAsk } from "../../src/hook/ask.js";
import type { Paths } from "../../src/paths.js";

export const HOUR_MS = 3_600_000;

export function warm(paths: Paths, cwd: string, sid: string, now: number): void {
  const stop = (at: number): unknown => onAsk({ hook_event_name: "Stop", session_id: sid, cwd, stop_hook_active: true }, paths, true, at);
  for (const at of [now - 2 * HOUR_MS, now - 3, now - 2, now - 1]) stop(at);
}
