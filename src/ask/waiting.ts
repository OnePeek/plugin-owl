// Daily and past items Claude flagged wait encrypted in the helper's store (state `waiting_review`, at most 7 days) until
// the first prompt of the next chat in their project opens the review box (LLD 4c "Review box"). Hooks never open that
// store: they read only these plain, content-free markers, one per project ref, holding the time the oldest item expires.
// The helper writes a marker when an item starts to wait and clears it when none is left (`WaitingReviewStore`).
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Paths } from "../paths.js";
import { writeJsonPrivate } from "../state/store.js";

/** A flagged daily or past item waits at most this long; then it counts as No. */
export const WAITING_MAX_MS = 7 * 24 * 60 * 60_000;

const REF = /^[0-9a-f]{64}$|^[A-Za-z0-9_-]{8,64}$/;
const dir = (paths: Pick<Paths, "root">): string => join(paths.root, "review-waiting");
const file = (paths: Pick<Paths, "root">, ref: string): string | undefined => (REF.test(ref) ? join(dir(paths), ref) : undefined);

/** One item waiting for review, as the helper's store gives it to the review tool. Text never reaches a hook. */
export interface WaitingReviewItem {
  id: string;
  kind: "daily" | "past";
  projectRef: string;
  topic: string;
  text: string;
  /** When it started to wait. */
  at: number;
}

/** The person's answer to one item. */
export interface ReviewAnswer {
  id: string;
  yes: boolean;
}

/**
 * P1's encrypted waiting store (jobs in state `waiting_review`), as this slice needs it. Pause, off and a No are checked
 * again by the store when it settles (R4).
 */
export interface WaitingReviewStore {
  /** The project's items still waiting (younger than 7 days), oldest first. */
  waiting(projectRef: string, now: number): Promise<WaitingReviewItem[]>;
  /** Yes: filtered again and queued with `asked: true`; No: only a content-free "no" is queued. Clears the marker when none is left. */
  settle(answers: readonly ReviewAnswer[], now: number): Promise<void>;
  /** The items were put in a review box: they are never offered again (closed or unanswered, they become a No). */
  offered(ids: readonly string[], now: number): Promise<void>;
}

/** Written by the store: items of this project wait; `until` is when the oldest one expires. */
export function markWaiting(paths: Pick<Paths, "root">, ref: string, firstAt: number): void {
  const f = file(paths, ref);
  if (f) writeJsonPrivate(f, { until: firstAt + WAITING_MAX_MS });
}

export function clearWaiting(paths: Pick<Paths, "root">, ref: string): void {
  const f = file(paths, ref);
  if (f) rmSync(f, { force: true });
}

/** True when an unexpired item of this project waits. Local files only, for the hook. */
export function waitingFor(paths: Pick<Paths, "root">, ref: string, now: number): boolean {
  const f = file(paths, ref);
  if (!f || !existsSync(f)) return false;
  try {
    const { until } = JSON.parse(readFileSync(f, "utf8")) as { until?: unknown };
    return typeof until === "number" && now < until;
  } catch {
    return false;
  }
}

/** How many projects have items waiting (for `/onepeek-owl:status` and the heartbeat's `waiting_review`). */
export function waitingProjects(paths: Pick<Paths, "root">, now: number): number {
  try {
    return readdirSync(dir(paths)).filter((r) => waitingFor(paths, r, now)).length;
  } catch {
    return 0;
  }
}

/** Until the helper's store is joined in: nothing waits, nothing is settled. */
export const NO_WAITING_STORE: WaitingReviewStore = { waiting: async () => [], settle: async () => undefined, offered: async () => undefined };
