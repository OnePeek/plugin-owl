// The one hourly claim per project for the whole computer (LLD 4c "Hourly ask"): of all chats, exactly one asks, at most
// once an hour. Daily and past reports are the helper's background runs, never a claim here.
// Claims are numbered files; making the next number is atomic (O_EXCL), so nobody needs a lock.
import { rmSync } from "node:fs";
import { clockHour, hourlyDue, HOURLY_MIN_MS } from "./hourly.js";
import { chatStart, turnsOf } from "./session.js";
export const HOUR_MS = HOURLY_MIN_MS;
export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const dirOf = (box, key) => `claims/${box.name(key)}`;
function latest(box, dir) {
    const n = Math.max(0, ...box.list(dir).flatMap((f) => (/^\d+$/.test(f) ? [Number(f)] : [])));
    return { n, ...(n > 0 ? { at: box.read(`${dir}/${n}`)?.at ?? 0 } : {}) };
}
/** Cheap look, before the one claim is tried: 60 minutes and 3 finished turns of this chat since the project's last claim. */
export function due(box, key, sessionId, now) {
    const { at } = latest(box, dirOf(box, key));
    const start = chatStart(box, sessionId);
    return hourlyDue({ ...(at === undefined ? {} : { lastClaimAt: at }), ...(start === undefined ? {} : { chatStartAt: start }), turns: turnsOf(box, sessionId), now });
}
/**
 * The claim, won by one caller: the rule is looked at again, then the next number is made. It is marked asked, not answered:
 * with no answer (F10) the next hour asks again and nothing loops.
 */
export function claim(box, key, sessionId, now, serverOffsetMs = 0) {
    const dir = dirOf(box, key);
    const { n, at } = latest(box, dir);
    if (!due(box, key, sessionId, now))
        return undefined;
    if (!box.create(`${dir}/${n + 1}`, { at: now }))
        return undefined;
    if (n > 1)
        rmSync(box.path(`${dir}/${n - 1}`), { force: true }); // two stay, so a slow chat cannot reuse a number
    return { window: clockHour(now, serverOffsetMs), from: at ?? chatStart(box, sessionId) ?? now - HOUR_MS };
}
/** An answer came. Kept for the token list; the hourly rule counts from claims. */
export function reported(box, key, now) {
    box.write(`${dirOf(box, key)}/reported`, { at: now });
}
/** When the project's last hourly claim was made (device clock), or undefined: never. For the helper's next_insight_at. */
export function lastClaimAt(box, key) {
    return latest(box, dirOf(box, key)).at;
}
