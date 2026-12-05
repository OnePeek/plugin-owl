// The heartbeat (LLD section 4c "Heartbeat and device status") and the helper's plain, content-free state files:
// - clock.json: the server clock's offset, from the last answer; every job window uses it (F20), never the laptop clock.
// - heartbeat.json: when the last one went and when the next may go (`min(cadence, 15 min)` while hooks fire; 429 waits),
//   the server's interval (LLD 4e cadence) and when the work steps last ran.
// - status.json: the last heartbeat body with its projects (keyed refs and counts, never a label), which the hooks,
//   /onepeek-owl:status and owl_status read (no key store, no network).
import { join } from "node:path";
import { HELPER } from "../config.js";
import { ENDED, OPEN } from "../jobs/states.js";
import { readJson, writeJsonPrivate } from "../state/store.js";
const DAY = 24 * 3_600_000;
export class ServerClock {
    file;
    local;
    constructor(file, local = Date.now) {
        this.file = file;
        this.local = local;
    }
    static in(helperDir, local) {
        return new ServerClock(join(helperDir, "clock.json"), local);
    }
    /** Known once a heartbeat answered. */
    known() {
        return typeof readJson(this.file, {}).offset_ms === "number";
    }
    now() {
        return this.local() + (readJson(this.file, {}).offset_ms ?? 0);
    }
    date() {
        return new Date(this.now()).toISOString().slice(0, 10);
    }
    /** From the answer's `server_time`, taken when it arrived. */
    set(serverTime) {
        const t = Date.parse(serverTime);
        if (Number.isFinite(t))
            writeJsonPrivate(this.file, { offset_ms: t - this.local() });
    }
}
/** LLD 4e cadence: `max(300, value)` seconds, or 1800 when the server gave none. */
export function cadenceMs(intervalS) {
    const s = typeof intervalS === "number" && Number.isFinite(intervalS) ? Math.max(HELPER.cadenceMinS, intervalS) : HELPER.cadenceDefaultS;
    return s * 1000;
}
/** LLD 4e: the heartbeat goes at `min(cadence, 15 min)`, so the server's 20-minute freshness rule holds. */
export const heartbeatEveryMs = (intervalS) => Math.min(cadenceMs(intervalS), HELPER.heartbeatEveryMs);
/**
 * When a heartbeat may go: at session start, or `min(cadence, 15 min)` after the last one, and never before a 429's
 * Retry-After. It also keeps the server's interval and when the helper's work steps (due runs, sends) last ran, which
 * are paced at the cadence (LLD 4e).
 */
export class HeartbeatTimer {
    file;
    constructor(file) {
        this.file = file;
    }
    static in(helperDir) {
        return new HeartbeatTimer(join(helperDir, "heartbeat.json"));
    }
    read() {
        return readJson(this.file, {});
    }
    write(patch) {
        const next = { ...this.read(), ...patch };
        for (const k of Object.keys(next))
            if (next[k] === undefined)
                delete next[k];
        writeJsonPrivate(this.file, next);
    }
    /** The server's last interval (seconds), if any. */
    interval() {
        const v = this.read().interval_s;
        return typeof v === "number" && Number.isFinite(v) ? v : undefined;
    }
    due(now, sessionStart) {
        const r = this.read();
        if (r.wait_until !== undefined && now < r.wait_until)
            return false;
        return sessionStart || r.sent_at === undefined || now - r.sent_at >= heartbeatEveryMs(this.interval());
    }
    /** After an answered heartbeat; `intervalS` is the answer's interval (absent: the default again). */
    sent(now, intervalS) {
        const { worked_at } = this.read();
        writeJsonPrivate(this.file, { sent_at: now, ...(intervalS !== undefined ? { interval_s: intervalS } : {}), ...(worked_at !== undefined ? { worked_at } : {}) });
    }
    waitUntil(at) {
        this.write({ wait_until: at });
    }
    /** The work steps are due once a cadence has passed since they last ran. */
    workDue(now) {
        const w = this.read().worked_at;
        return w === undefined || now - w >= cadenceMs(this.interval()) || now < w;
    }
    worked(now) {
        this.write({ worked_at: now });
    }
}
/** The earliest of the next hourly ask and the next daily run (an open daily job's next try, else the next server day). */
export function nextInsightAt(s) {
    const tries = s.jobs.filter((j) => j.kind === "daily" && OPEN.has(j.state)).map((j) => Math.max(Date.parse(j.next_try), s.now));
    const daily = tries.length ? Math.min(...tries) : (Math.floor(s.now / DAY) + 1) * DAY;
    const hourly = s.nextHourlyAt ? Date.parse(s.nextHourlyAt) : Number.POSITIVE_INFINITY;
    const at = Math.min(daily, hourly);
    return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}
/** HeartbeatRequest: state and counts only. Problem wins over paused (a paused device with a broken key still says so). */
export function heartbeatBody(s) {
    const recent = (j) => j.ended_at !== undefined && s.now - Date.parse(j.ended_at) <= HELPER.keepMs;
    // a past job that ended here because Claude could not tell the person's commits waits for the email: not a gave-up (LLD 4e)
    const gaveUp = s.jobs.filter((j) => (j.state === "gave_up" || (ENDED.has(j.state) && j.outcome === "gave_up")) && j.reason !== "no_git_email" && recent(j)).length;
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
export const statusFile = (helperDir) => join(helperDir, "status.json");
export function writeStatus(helperDir, body, at) {
    writeJsonPrivate(statusFile(helperDir), { ...body, at: new Date(at).toISOString() });
}
