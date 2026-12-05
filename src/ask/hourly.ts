// The hourly rule (LLD 4c "Hourly ask"), as pure functions so the hook decides from local facts in well under 100 ms:
// a project is asked when at least 60 minutes and at least 3 finished turns lie between its last hourly claim (or, before
// any, the chat's first noted event) and now. The job covers one clock hour on the server's clock (F20).
export const HOURLY_MIN_MS = 60 * 60_000;
export const HOURLY_MIN_TURNS = 3;

/** One clock hour, ISO 8601 UTC: the hourly job's `window`. */
export interface Window {
  from: string;
  to: string;
}

export interface HourlyFacts {
  /** The project's last hourly claim on this computer (any chat). */
  lastClaimAt?: number;
  /** The first event this chat noted in the project. */
  chatStartAt?: number;
  /** Finished turns of this chat, by time. */
  turns: readonly number[];
  now: number;
}

/** The point the rule counts from: the last claim, else the chat's start. A clock set back counts from now. */
function since(f: HourlyFacts): number | undefined {
  const at = f.lastClaimAt ?? f.chatStartAt;
  return at === undefined ? undefined : Math.min(at, f.now);
}

export function hourlyDue(f: HourlyFacts): boolean {
  const from = since(f);
  if (from === undefined) return false;
  if (f.lastClaimAt !== undefined && f.now < f.lastClaimAt) return Math.abs(f.now - f.lastClaimAt) >= HOURLY_MIN_MS; // set back: never silent longer than an hour
  if (f.now - from < HOURLY_MIN_MS) return false;
  return f.turns.filter((t) => t > from && t <= f.now).length >= HOURLY_MIN_TURNS;
}

/** The clock hour the claim falls in, on the server's clock. Two claims are at least 60 minutes apart, so never in one hour. */
export function clockHour(deviceNow: number, serverOffsetMs = 0): Window {
  const at = deviceNow + serverOffsetMs;
  const from = at - (((at % HOURLY_MIN_MS) + HOURLY_MIN_MS) % HOURLY_MIN_MS);
  return { from: new Date(from).toISOString(), to: new Date(from + HOURLY_MIN_MS).toISOString() };
}

/** Why a Stop is not asked, checked before any file: headless, Owl's own background run, plan mode, or a turn Owl blocked. */
export type QuickSkip = "headless" | "internal" | "plan" | "active";

export const internalRun = (): boolean => process.env["ONEPEEK_WORKLOG_INTERNAL"] === "1";

export function quickSkip(ev: Record<string, unknown>, canAsk: boolean, internal = internalRun()): QuickSkip | undefined {
  if (internal) return "internal";
  if (!canAsk) return "headless";
  if (ev["permission_mode"] === "plan") return "plan";
  return ev["stop_hook_active"] === false ? undefined : "active"; // unclear counts as active: never a loop (F10)
}
