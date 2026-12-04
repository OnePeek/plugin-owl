// Coverage sync (LLD section 4c "Server coverage", "Job ledger"): the server is the source of truth for what is done.
// From a fresh heartbeat answer the helper (1) takes the server clock (F20), (2) keeps a new project key and drops the
// open, not yet queued daily and past jobs of refs that no longer exist (a queued report is the sender's), (3) marks every
// local job the server stored as acked (F2), and (4) makes the missing past and daily jobs (F4: a lost ledger is rebuilt
// here). Acked jobs are never made again, and there is at most one open daily job per project.
import { originUrl } from "../git/log.js";
import { dailyWindow, jobId, pastWindow, projectRef } from "../jobs/id.js";
import { OPEN } from "../jobs/states.js";
export async function refProjects(local, git, key) {
    const out = [];
    for (const p of local.projects())
        out.push({ ref: projectRef(key, await originUrl(git, p.root), p.root), root: p.root, included_on: p.included_on });
    return out;
}
const NONE = (ref) => ({ project_ref: ref, past: "none", last_daily_date: null, last_hourly_at: null, jobs_today: { daily: 0, past: 0 } });
export async function syncCoverage(a, d) {
    d.clock.set(a.server_time);
    const now = d.clock.now();
    const at = new Date(now).toISOString();
    const keyChanged = d.local.projectKey() !== a.project_key;
    if (keyChanged)
        d.local.saveProjectKey(a.project_key);
    const projects = await refProjects(d.local, d.git, a.project_key);
    const refs = new Set(projects.map((p) => p.ref));
    const acked = new Set(a.acked_job_ids);
    for (const j of d.ledger.scan().jobs) {
        if (!OPEN.has(j.state))
            continue;
        if (acked.has(j.id))
            await d.ledger.move(j.id, "acked", {}, at);
        else if (keyChanged && j.kind !== "hourly" && j.state !== "queued" && !refs.has(j.project_ref))
            await d.ledger.move(j.id, "dropped", { last_error: "project_key_changed" }, at);
    }
    const id = d.local.identity();
    const made = [];
    if (!id)
        return { projects, storedToday: sumToday(a), made };
    const open = d.ledger.scan().jobs.filter((j) => OPEN.has(j.state));
    const make = (kind, ref, window) => {
        const jid = jobId({ account_ref: id.account_ref, project_ref: ref, kind, window });
        if (acked.has(jid))
            return;
        if (d.ledger.create({ id: jid, kind, project_ref: ref, window, next_try: at, owl_version: d.local.pluginVersion, made_at: at }))
            made.push(jid);
    };
    for (const p of projects) {
        const cov = a.projects.find((c) => c.project_ref === p.ref) ?? NONE(p.ref);
        if (cov.past === "none")
            make("past", p.ref, pastWindow(p.included_on));
        if (!open.some((j) => j.kind === "daily" && j.project_ref === p.ref)) {
            const w = dailyWindow(a.server_date, cov.last_daily_date, p.included_on);
            if (w)
                make("daily", p.ref, w);
        }
    }
    return { projects, storedToday: sumToday(a), made };
}
function sumToday(a) {
    return a.projects.reduce((s, p) => ({ daily: s.daily + p.jobs_today.daily, past: s.past + p.jobs_today.past }), { daily: 0, past: 0 });
}
