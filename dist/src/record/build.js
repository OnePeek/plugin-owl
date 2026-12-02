function head(m, kind) {
    return { schema: "worklog_record.v2", kind, env: m.env, audience: "onepeek-ai-plugin", install_id: m.install_id, seq: m.seq, prev_hash: m.prev_hash, created_at_device: m.created_at_device, key_store: m.key_store, plugin_version: m.plugin_version, plugin_build_sha256: m.plugin_build_sha256, prompt_sha256: m.prompt_sha256, tool: m.tool, tool_version: m.tool_version };
}
export function buildSession(m, sessionRef, usage, commits, insight) {
    const r = head(m, "session");
    r.session_ref = sessionRef;
    const u = {
        started_at_device: usage.started_at_device,
        ended_at_device: usage.ended_at_device,
        active_seconds: usage.active_seconds,
        prompt_count: usage.prompt_count,
        tool_calls: { ...usage.tool_calls },
    };
    // a field the tool cannot give is left out and named in `unsupported`, never sent as 0 (AIP-J3)
    if (usage.turn_count !== undefined)
        u.turn_count = usage.turn_count;
    if (usage.ai_lines_added !== undefined)
        u.ai_lines_added = usage.ai_lines_added;
    if (usage.ai_lines_removed !== undefined)
        u.ai_lines_removed = usage.ai_lines_removed;
    if (usage.models !== undefined)
        u.models = usage.models.map((x) => ({ model_id: x.model_id, turns: x.turns }));
    if (usage.tests !== undefined)
        u.tests = { ...usage.tests };
    if (usage.builds !== undefined)
        u.builds = { ...usage.builds };
    if (usage.subagents_used !== undefined)
        u.subagents_used = usage.subagents_used;
    if (usage.unsupported !== undefined && usage.unsupported.length > 0)
        u.unsupported = [...usage.unsupported];
    r.usage = u;
    if (commits.length > 0)
        r.commits = commits.slice(0, 50).map((c) => ({ hash: c.hash, files_changed: c.files_changed, insertions: c.insertions, deletions: c.deletions }));
    if (insight)
        r.insight = { summary: insight.summary, task_type: insight.task_type, decisions: [...insight.decisions], skills: [...insight.skills] };
    return r;
}
/** The content-free entry that stands in for a record that will not be sent (discarded by the person, held by the server, aged out). */
export function buildGap(m, kind, reason) {
    const r = head(m, kind);
    if (reason)
        r.reason_code = reason;
    return r;
}
