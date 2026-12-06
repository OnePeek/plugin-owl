const JOB_KINDS = ["hourly", "daily", "past"];
export const isJobContent = (c) => c !== undefined && JOB_KINDS.includes(c.kind);
/** A job's report as content. An item the person was asked about (`ask_user`) and kept goes with `asked: true`. */
export function jobContent(job, report, consentVersion) {
    const base = { kind: job.kind, job_id: job.id, window: { from: job.window.from, to: job.window.to }, project_ref: job.project_ref, consent_version: consentVersion };
    if (report.outcome === "gave_up")
        return { ...base, outcome: "gave_up", reason: report.reason };
    if (report.outcome === "empty" || report.items.length === 0)
        return { ...base, outcome: "empty" };
    return { ...base, outcome: "insights", items: report.items.map(({ topic, text, ask_user }) => ({ topic, text, asked: ask_user })), ...(report.skills.length === 0 ? {} : { skills: [...report.skills] }) };
}
/** The content of a draft. A draft saved without a consent version goes with the one that counts now (`current`). */
export function insightContent(d, current) {
    const consentVersion = d.consentVersion ?? current;
    if (d.withheld)
        return { kind: "withheld", source: d.withheld.source, project_ref: d.projectId, count: d.withheld.count, consent_version: consentVersion };
    return {
        kind: "insights",
        source: d.source,
        period: { start: d.periodStart, end: d.periodEnd },
        project_ref: d.projectId,
        items: d.items.map(({ topic, text, asked }) => ({ topic, text, asked })),
        consent_version: consentVersion,
        ...(d.sessionRef === undefined ? {} : { session_ref: d.sessionRef }),
        ...(d.skills.length === 0 ? {} : { skills: [...d.skills] }),
        ...(d.facts === undefined || d.source === "past" ? {} : { facts: { started_at_device: d.facts.started_at_device, ended_at_device: d.facts.ended_at_device, turn_count: d.facts.turn_count, ...(d.facts.model_id === undefined ? {} : { model_id: d.facts.model_id }) } }),
        ...(d.commitIds.length === 0 ? {} : { commit_ids: [...d.commitIds] }),
    };
}
export function choiceContent(c, consentVersion) {
    return { kind: "project_choice", project_ref: c.ref, included: c.included, consent_version: consentVersion };
}
function head(m, kind) {
    return { schema: "worklog_record.v3", kind, ...fields(m) };
}
function fields(m) {
    return { env: m.env, audience: "onepeek-ai-plugin", install_id: m.install_id, seq: m.seq, prev_hash: m.prev_hash, created_at_device: m.created_at_device, key_store: m.key_store, plugin_version: m.plugin_version, plugin_build_sha256: m.plugin_build_sha256, rules_sha256: m.rules_sha256, tool: m.tool, tool_version: m.tool_version };
}
export function buildContent(m, c) {
    if (isJobContent(c))
        return buildJob(m, c);
    const r = head(m, c.kind);
    r.project_ref = c.project_ref;
    r.consent_version = c.consent_version;
    if (c.kind === "project_choice") {
        r.included = c.included;
        return r;
    }
    if (c.kind === "withheld") {
        r.source = c.source;
        r.count = c.count;
        return r;
    }
    r.source = c.source;
    r.period = { start: c.period.start, end: c.period.end };
    r.items = c.items.map(({ topic, text, asked }) => ({ topic, text, asked }));
    if (c.session_ref !== undefined)
        r.session_ref = c.session_ref;
    if (c.skills !== undefined && c.skills.length > 0)
        r.skills = [...c.skills];
    if (c.facts !== undefined && c.source !== "past")
        r.facts = { ...c.facts };
    if (c.commit_ids !== undefined)
        r.commit_ids = [...c.commit_ids];
    return r;
}
/** Schema 4 job report, field by field. */
function buildJob(m, c) {
    const r = { schema: "worklog_record.v4", kind: c.kind, ...fields(m), job_id: c.job_id, window: { from: c.window.from, to: c.window.to }, outcome: c.outcome, project_ref: c.project_ref, consent_version: c.consent_version };
    if (c.outcome === "gave_up")
        r.reason = c.reason;
    if (c.outcome === "insights") {
        r.items = c.items.map(({ topic, text, asked }) => ({ topic, text, asked }));
        if (c.skills !== undefined && c.skills.length > 0)
            r.skills = [...c.skills];
    }
    return r;
}
/** The content-free entry that stands in for a record that will not be sent (held by the server, or aged out). Schema 4
 * (contract RecordV4: `held` and `expired` carry `reason_code` and nothing else), so it outlives the v3 retirement. */
export function buildGap(m, kind, reason) {
    return { schema: "worklog_record.v4", kind, ...fields(m), reason_code: reason };
}
