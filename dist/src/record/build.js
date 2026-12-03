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
    return { schema: "worklog_record.v3", kind, env: m.env, audience: "onepeek-ai-plugin", install_id: m.install_id, seq: m.seq, prev_hash: m.prev_hash, created_at_device: m.created_at_device, key_store: m.key_store, plugin_version: m.plugin_version, plugin_build_sha256: m.plugin_build_sha256, rules_sha256: m.rules_sha256, tool: m.tool, tool_version: m.tool_version };
}
export function buildContent(m, c) {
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
/** The content-free entry that stands in for a record that will not be sent (held by the server, or aged out). */
export function buildGap(m, kind, reason) {
    const r = head(m, kind);
    r.reason_code = reason;
    return r;
}
