// Daily and past items Claude flagged (`ask_user`) wait here, sealed, for the review box (LLD section 4c "Review box";
// decision 688): state `waiting_review`, at most 7 days. The job stays `written` meanwhile. The review box (P2) answers
// with the item numbers the person said Yes to; closed, unanswered or older than 7 days is No for every flagged item.
// Either way the job's one report is then `insights` with the kept items, or `empty` when none is kept.
import { rmSync } from "node:fs";
/** Every flagged item has an answer: the indexes said Yes to, else undefined. */
export function answeredYes(w) {
    const a = w.answers ?? {};
    if (!w.flagged.every((_, i) => typeof a[String(i)] === "boolean"))
        return undefined;
    return new Set(w.flagged.flatMap((_, i) => (a[String(i)] ? [i] : [])));
}
const DIR = "waiting";
/** The report once the review is over: `yes` holds the indexes in `flagged` the person said Yes to. */
export function afterReview(w, yes = new Set()) {
    const items = [...w.kept, ...w.flagged.filter((_, i) => yes.has(i))];
    const held = w.held ? { held: w.held } : {};
    return items.length > 0 ? { outcome: "insights", items, skills: w.skills, ...held } : { outcome: "empty", ...held };
}
/** Splits a run's items: nothing flagged is a report now; anything flagged waits for review. */
export function splitForReview(items) {
    return { kept: items.filter((i) => !i.ask_user), flagged: items.filter((i) => i.ask_user) };
}
export class WaitingStore {
    box;
    constructor(box) {
        this.box = box;
    }
    rel(jobId) {
        return `${DIR}/${this.box.name(jobId)}`;
    }
    put(w) {
        this.box.write(this.rel(w.job_id), w);
    }
    get(jobId) {
        return this.box.read(this.rel(jobId));
    }
    all() {
        return this.box.readAll(DIR).all;
    }
    /** For the heartbeat's `waiting_review`: flagged items, not jobs. */
    count() {
        return this.all().reduce((n, w) => n + w.flagged.length, 0);
    }
    remove(jobId) {
        rmSync(this.box.path(this.rel(jobId)), { force: true });
    }
    /** Entries older than `keepMs`: their review is over (No). */
    expired(now, keepMs) {
        return this.all().filter((w) => now - Date.parse(w.made_at) > keepMs);
    }
}
