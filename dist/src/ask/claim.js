// The one claim per project for the whole computer: of all chats, exactly one asks, at most once an hour (LLD 4a), plus
// once at the session start after a chat of the project ended.
// Claims are numbered files; making the next number is atomic, so nobody needs a lock.
import { rmSync } from "node:fs";
export const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const PAST_DAYS = 30;
export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const dirOf = (box, key) => `claims/${box.name(key)}`;
function latest(box, dir) {
    const n = Math.max(0, ...box.list(dir).flatMap((f) => (/^\d+$/.test(f) ? [Number(f)] : [])));
    return { n, ...(n > 0 ? { at: box.read(`${dir}/${n}`)?.at ?? 0 } : {}) };
}
/** A chat of the project ended: nothing can be asked in it any more, so the next session start asks at once (decision 624). */
export function reportDue(box, key, now) {
    box.write(`${dirOf(box, key)}/due`, { at: now });
}
const isDue = (box, dir) => box.read(`${dir}/due`) !== undefined;
/** Cheap look, before the one claim is tried. A clock set back must not silence a project for longer than an hour. */
export function due(box, key, now, start = false) {
    const dir = dirOf(box, key);
    const { at } = latest(box, dir);
    return at === undefined || Math.abs(now - at) >= HOUR_MS || (start && isDue(box, dir));
}
/**
 * The claim, won by one caller. The question covers the time since the last answer; the first one in a project, and any
 * before a first answer, the past 30 days. It is marked asked, not answered: with no answer, the next one asks again.
 */
export function claim(box, key, now, start = false) {
    const dir = dirOf(box, key);
    const { n, at } = latest(box, dir);
    const owed = start && isDue(box, dir);
    if (at !== undefined && Math.abs(now - at) < HOUR_MS && !owed)
        return undefined;
    if (!box.create(`${dir}/${n + 1}`, { at: now }))
        return undefined;
    if (n > 1)
        rmSync(box.path(`${dir}/${n - 1}`), { force: true }); // two stay, so a slow chat cannot reuse a number
    if (owed)
        rmSync(box.path(`${dir}/due`), { force: true });
    const last = box.read(`${dir}/reported`)?.at;
    const from = last === undefined ? now - PAST_DAYS * DAY_MS : Math.max(now - PAST_DAYS * DAY_MS, Math.min(now, last));
    return { source: start || last === undefined ? "session_start" : "hourly", from, first: last === undefined };
}
/** An answer came: the next question starts from here. */
export function reported(box, key, now) {
    box.write(`${dirOf(box, key)}/reported`, { at: now });
}
