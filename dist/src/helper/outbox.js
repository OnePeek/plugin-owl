// The helper's Outbox (ports.ts) on the existing spool and sender: one written job report becomes one job draft in the
// spool (filtered and recorded here), the engine signs and sends it with the v3 chain (no second sender), and how each job
// ended is read back from the spool states. Idempotent by job id: a crash between put and the ledger move puts nothing twice.
// The only file of its own is a plain list of job ids put and not yet ended (no content, no path).
import { join } from "node:path";
import { learnNames, readBlocklist, readOriginNames } from "../clean/learned.js";
import { screenV3 } from "../clean/v3.js";
import { send as engineSend } from "../cli/engine.js";
import { withLock } from "../cli/lock.js";
import { allChoices, offNames, yesOf } from "../project/choices.js";
import { jobContent } from "../record/build.js";
import { REASONS } from "../reasons.js";
import { Box, readJson, writeJsonPrivate } from "../state/store.js";
export const jobItemId = (jobId) => `job:${jobId}`;
const withheldId = (jobId) => `job:${jobId}:withheld`;
const LOCK_WAIT_MS = 30_000;
async function defaultNames(ctx, root, box) {
    const off = offNames(box);
    if (!off)
        return undefined; // unknown: a left-out name could slip through
    const key = allChoices(box).find((c) => c.path === root)?.key;
    return { ...(await learnNames(root, readBlocklist(join(ctx.paths.policyDir, "blocklist.json")), key === undefined ? [] : readOriginNames(box, key))), off };
}
const asReason = (r) => (REASONS.includes(r ?? "") ? r : "schema_invalid");
/** How one job's draft ended, from its spool item (undefined: deleted, the project is out or the consent is gone). */
export function deliveryOf(jobId, it) {
    if (!it)
        return { job_id: jobId, kind: "dropped" };
    const gap = it.signed?.record.kind === "held" || it.signed?.record.kind === "expired";
    if (it.state === "sent")
        return it.held || gap ? { job_id: jobId, kind: "refused", code: asReason(it.reason ?? (it.signed?.record.kind === "expired" ? "record_too_old" : undefined)) } : { job_id: jobId, kind: "acked" };
    if (it.state === "stored")
        return { job_id: jobId, kind: "acked" };
    if (it.state === "dropped")
        return it.reason === "job_already_recorded" ? { job_id: jobId, kind: "acked" } : { job_id: jobId, kind: "dropped" };
    return { job_id: jobId, kind: "later" };
}
export class SpoolOutbox {
    d;
    constructor(d) {
        this.d = d;
    }
    list() {
        const v = readJson(this.d.listFile, []);
        return Array.isArray(v) ? v.filter((x) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x)) : [];
    }
    remember(jobId) {
        const l = this.list();
        if (!l.includes(jobId))
            writeJsonPrivate(this.d.listFile, [...l, jobId]);
    }
    inSpool(jobId) {
        return this.d.ctx.spool.items().some((i) => i.id === jobItemId(jobId));
    }
    has(jobId) {
        return this.list().includes(jobId) || this.inSpool(jobId);
    }
    /** Filters the report's text, records the job draft (and a `withheld` count for what the filter took out). Throws when it cannot be recorded now. */
    async put(job, report) {
        const { ctx } = this.d;
        if (this.inSpool(job.id))
            return this.remember(job.id);
        const box = Box.open(ctx.paths);
        const installId = ctx.vault().install?.install_id;
        if (!box || !installId || box.who.installId !== installId)
            throw new Error("not_connected");
        const root = (await this.d.refs()).get(job.project_ref);
        const choice = root === undefined ? undefined : box.readAll("choices").all.find((c) => c.path === root);
        if (!choice?.included)
            return this.remember(job.id); // the project is out: nothing is recorded, the job ends as dropped
        let r = report;
        // what the answer screen dropped before the report was made (LLD 4e "Private names")
        let held = r.outcome === "gave_up" ? 0 : (r.held ?? 0);
        if (r.outcome === "insights") {
            const names = await (this.d.names ? this.d.names(root, box) : defaultNames(ctx, root, box));
            if (!names)
                throw new Error("names_unreadable");
            const items = r.items.filter((i) => screenV3(i.text, names) === null);
            const skills = r.skills.filter((s) => screenV3(s, names) === null);
            held += r.items.length - items.length;
            r = items.length > 0 ? { outcome: "insights", items, skills } : { outcome: "empty" };
        }
        const { accountId, consentVersion } = box.who;
        const now = ctx.now();
        const draft = (content) => ({ created_at_device: new Date(now).toISOString(), account_id: accountId, content, yes: yesOf(choice), project_id: choice.ref });
        const done = await withLock(ctx.paths.lockFile, () => {
            const known = new Set(ctx.spool.items().map((i) => i.id));
            if (!known.has(jobItemId(job.id)))
                ctx.spool.append({ t: "pending", id: jobItemId(job.id), at: now, install_id: installId, draft: draft(jobContent(job, r, consentVersion)) });
            if (held > 0 && !known.has(withheldId(job.id)))
                ctx.spool.append({ t: "pending", id: withheldId(job.id), at: now, install_id: installId, draft: { ...draft({ kind: "withheld", source: "filter", project_ref: choice.ref, count: held, consent_version: consentVersion }), project_id: choice.ref } });
        }, LOCK_WAIT_MS);
        if (!done.ok)
            throw new Error("busy");
        this.remember(job.id);
    }
    /** Refused items in the spool (held or gap entries), each named by its project choice's ref, mapped to the folder. */
    notSent(since) {
        const box = Box.open(this.d.ctx.paths);
        if (!box)
            return [];
        const choices = box.readAll("choices").all;
        return this.d.ctx.spool.items().flatMap((it) => {
            const d = deliveryOf(it.id, it);
            if (d.kind !== "refused" || it.created < since)
                return [];
            const content = it.draft?.content;
            const ref = it.draft?.project_id ?? (typeof content?.project_ref === "string" ? content.project_ref : undefined);
            const root = ref === undefined ? undefined : choices.find((c) => c.ref === ref)?.path;
            return root === undefined ? [] : [{ root, reason: d.code, at: it.created }];
        });
    }
    async drain() {
        const { ctx } = this.d;
        const ids = this.list();
        if (ids.length === 0)
            return { deliveries: [] };
        await (this.d.send ?? engineSend)(ctx, { refs: await this.d.refs() });
        const items = new Map(ctx.spool.items().map((i) => [i.id, i]));
        const deliveries = ids.map((id) => deliveryOf(id, items.get(jobItemId(id))));
        writeJsonPrivate(this.d.listFile, deliveries.filter((x) => x.kind === "later").map((x) => x.job_id));
        const blocked = ctx.controls().blocked;
        const problem = blocked === "revoked" || blocked === "disconnected" ? "disconnected" : blocked === "reconnect" || blocked === "scope" || blocked === "expired" ? "needs_signin" : undefined;
        return { deliveries, ...(problem ? { problem } : {}) };
    }
}
