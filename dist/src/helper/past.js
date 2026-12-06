// Owl v4 past jobs as the helper drives them (LLD section 4e "Past job", "Heartbeat order", "Git email"). The jobs side
// (src/jobs/past.ts) makes the job and ends it on the device; this file keeps the helper's two plain, content-free notes
// (keyed refs and dates only, never a path, label or address):
// - past-covered.json: the refs whose past work the server last said is covered or given up, so a past job is never
//   written again before the heartbeat once its file was pruned;
// - email-wanted.json: the refs that wait for the person's git email (a past run, or a daily run with nothing, could not
//   tell the person's commits), with the date the wait began.
import { join } from "node:path";
import { makePastJob, nextPastAttempt, pastAttempt } from "../jobs/past.js";
import { readJson, writeJsonPrivate } from "../state/store.js";
const HEX64 = /^[0-9a-f]{64}$/;
const refsOf = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && HEX64.test(x)) : []);
/** The refs whose past work the server covers (or gave up), from the last answered heartbeat. */
export class PastCovered {
    file;
    constructor(file) {
        this.file = file;
    }
    static in(helperDir) {
        return new PastCovered(join(helperDir, "past-covered.json"));
    }
    refs() {
        return new Set(refsOf(readJson(this.file, {}).refs));
    }
    set(refs) {
        const next = [...new Set(refs)].sort();
        const cur = [...this.refs()].sort();
        if (next.join() !== cur.join())
            writeJsonPrivate(this.file, { refs: next });
    }
}
/** The refs that wait for the person's git email, each with the server date the wait began. */
export class EmailWanted {
    file;
    constructor(file) {
        this.file = file;
    }
    static in(helperDir) {
        return new EmailWanted(join(helperDir, "email-wanted.json"));
    }
    all() {
        const v = readJson(this.file, {}).refs;
        const out = new Map();
        if (v && typeof v === "object" && !Array.isArray(v))
            for (const [k, d] of Object.entries(v))
                if (HEX64.test(k) && typeof d === "string")
                    out.set(k, d);
        return out;
    }
    has(ref) {
        return this.all().has(ref);
    }
    add(ref, date) {
        const m = this.all();
        if (m.has(ref))
            return;
        m.set(ref, date);
        writeJsonPrivate(this.file, { refs: Object.fromEntries(m) });
    }
    remove(ref) {
        const m = this.all();
        if (m.delete(ref))
            writeJsonPrivate(this.file, { refs: Object.fromEntries(m) });
    }
    /** Only refs of projects still included stay. */
    keep(refs) {
        const m = this.all();
        let changed = false;
        for (const k of [...m.keys()])
            if (!refs.has(k))
                changed = m.delete(k) || changed;
        if (changed)
            writeJsonPrivate(this.file, { refs: Object.fromEntries(m) });
    }
}
export function pastJobs(owlRoot, local) {
    const key = (root) => local.choiceKey?.(root);
    return {
        attempt: (root) => {
            const k = key(root);
            return k ? pastAttempt(owlRoot, k) : 1;
        },
        next: (root) => {
            const k = key(root);
            return k ? nextPastAttempt(owlRoot, k) : undefined;
        },
    };
}
/** Writes one project's past job at its current attempt; its id when made. */
export function makePast(m, p) {
    return makePastJob(m.ledger, { account_ref: m.account_ref, owl_version: m.owl_version, at: m.at, ...(m.acked ? { acked: m.acked } : {}) }, { ref: p.ref, included_on: p.included_on, attempt: m.past.attempt(p.root) });
}
/**
 * LLD 4e "Heartbeat order" step 1: before the heartbeat, the past job of each included project whose past work the server
 * did not cover at the last answer, and that waits for no email. Its window is known locally. Returns the ids made.
 */
export function writePastFirst(m, projects, covered, wanted) {
    const made = [];
    for (const p of projects) {
        if (covered.has(p.ref) || wanted.has(p.ref))
            continue;
        const id = makePast(m, p);
        if (id)
            made.push(id);
    }
    return made;
}
