// Daily and past items Claude flagged wait encrypted in the helper's store (state `waiting_review`, at most 7 days) until
// the first prompt of the next chat in their project opens the review box (LLD 4c "Review box"). Hooks never open that
// store: they read only these plain, content-free markers, one per project ref, holding the time the oldest item expires.
// The helper writes a marker when an item starts to wait and clears it when none is left (`WaitingReviewStore`).
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeJsonPrivate } from "../state/store.js";
/** A flagged daily or past item waits at most this long; then it counts as No. */
export const WAITING_MAX_MS = 7 * 24 * 60 * 60_000;
const REF = /^[0-9a-f]{64}$|^[A-Za-z0-9_-]{8,64}$/;
const dir = (paths) => join(paths.root, "review-waiting");
const file = (paths, ref) => (REF.test(ref) ? join(dir(paths), ref) : undefined);
/** Written by the store: items of this project wait; `until` is when the oldest one expires. */
export function markWaiting(paths, ref, firstAt) {
    const f = file(paths, ref);
    if (f)
        writeJsonPrivate(f, { until: firstAt + WAITING_MAX_MS });
}
export function clearWaiting(paths, ref) {
    const f = file(paths, ref);
    if (f)
        rmSync(f, { force: true });
}
/** True when an unexpired item of this project waits. Local files only, for the hook. */
export function waitingFor(paths, ref, now) {
    const f = file(paths, ref);
    if (!f || !existsSync(f))
        return false;
    try {
        const { until } = JSON.parse(readFileSync(f, "utf8"));
        return typeof until === "number" && now < until;
    }
    catch {
        return false;
    }
}
/** How many projects have items waiting (for `/onepeek-owl:status` and the heartbeat's `waiting_review`). */
export function waitingProjects(paths, now) {
    try {
        return readdirSync(dir(paths)).filter((r) => waitingFor(paths, r, now)).length;
    }
    catch {
        return 0;
    }
}
/** Until the helper's store is joined in: nothing waits, nothing is settled. */
export const NO_WAITING_STORE = { waiting: async () => [], settle: async () => undefined, offered: async () => undefined };
