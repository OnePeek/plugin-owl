// Schema 4 validator (contract RecordV4): job reports by outcome, content only for insights, hourly-only facts. Invented data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildGap } from "../../../src/record/build.js";
import { validateRecord } from "../../../src/record/schema.js";

const H = "a".repeat(64);
const head = { schema: "worklog_record.v4", env: "local", audience: "onepeek-ai-plugin", install_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", seq: 1, prev_hash: "0".repeat(64), created_at_device: "2026-12-04T10:00:00Z", key_store: "software", plugin_version: "0.4.0", plugin_build_sha256: H, rules_sha256: H, tool: "claude_code", tool_version: "2.0.0" };
const job = { job_id: "b".repeat(64), window: { from: "2026-12-03T00:00:00Z", to: "2026-12-04T00:00:00Z" }, project_ref: "c".repeat(64), consent_version: "insights-1" };
const items = [{ topic: "highlight", text: "Built a retry queue for uploads.", asked: false }];
const codes = (r: unknown): string[] => validateRecord(r).map((e) => `${e.path}:${e.code}`);

test("v4: a daily insights, an empty and a gave_up report are valid", () => {
  assert.deepEqual(codes({ ...head, kind: "daily", ...job, outcome: "insights", items, skills: ["TypeScript"] }), []);
  assert.deepEqual(codes({ ...head, kind: "past", ...job, outcome: "empty" }), []);
  assert.deepEqual(codes({ ...head, kind: "daily", ...job, outcome: "gave_up", reason: "attempts_exhausted" }), []);
});

test("v4: content is forbidden on empty and gave_up; reason only on gave_up; facts only on hourly", () => {
  assert.ok(codes({ ...head, kind: "daily", ...job, outcome: "empty", items }).includes("items:forbidden_field"));
  assert.ok(codes({ ...head, kind: "daily", ...job, outcome: "gave_up" }).includes("reason:required"));
  assert.ok(codes({ ...head, kind: "daily", ...job, outcome: "insights", items, reason: "update_needed" }).includes("reason:forbidden_field"));
  const facts = { started_at_device: "2026-12-04T09:00:00Z", ended_at_device: "2026-12-04T10:00:00Z", turn_count: 3 };
  assert.ok(codes({ ...head, kind: "daily", ...job, outcome: "insights", items, facts }).includes("facts:forbidden_field"));
  assert.deepEqual(codes({ ...head, kind: "hourly", ...job, window: { from: "2026-12-04T09:00:00Z", to: "2026-12-04T10:00:00Z" }, outcome: "insights", items, facts }), []);
});

test("v4: job id and project ref are hex 64; windows are whole hours, from before to; v3 fields are unknown", () => {
  assert.ok(codes({ ...head, kind: "past", ...job, job_id: "x", outcome: "empty" }).includes("job_id:pattern"));
  assert.ok(codes({ ...head, kind: "past", ...job, project_ref: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", outcome: "empty" }).includes("project_ref:pattern"));
  assert.ok(codes({ ...head, kind: "past", ...job, window: { from: "2026-12-03T00:30:00Z", to: "2026-12-04T00:00:00Z" }, outcome: "empty" }).includes("window.from:pattern"));
  assert.ok(codes({ ...head, kind: "past", ...job, window: { from: "2026-12-04T00:00:00Z", to: "2026-12-03T00:00:00Z" }, outcome: "empty" }).includes("window:range"));
  assert.ok(codes({ ...head, kind: "past", ...job, outcome: "empty", period: { start: "2026-12-03", end: "2026-12-03" } }).includes("period:unknown_field"));
  assert.ok(codes({ ...head, kind: "insights", ...job, outcome: "empty" }).includes("kind:enum"));
});

test("v4: withheld, project choice and gaps keep their v3 shape without a job id", () => {
  assert.deepEqual(codes({ ...head, kind: "withheld", source: "filter", project_ref: "c".repeat(64), count: 2, consent_version: "insights-1" }), []);
  assert.deepEqual(codes({ ...head, kind: "held", reason_code: "cleaner_hit" }), []);
  assert.ok(codes({ ...head, kind: "held", reason_code: "cleaner_hit", job_id: "b".repeat(64) }).includes("job_id:forbidden_field"));
});

test("v4: buildGap signs a schema 4 held or expired entry with the reason code and nothing else", () => {
  const meta = { tool: "claude_code" as const, env: "local" as const, install_id: head.install_id, seq: 7, prev_hash: "d".repeat(64), created_at_device: "2026-12-04T10:00:00.000Z", key_store: "software" as const, plugin_version: "0.4.0", plugin_build_sha256: H, rules_sha256: H, tool_version: "2.0.0" };
  for (const [kind, reason] of [["held", "content_held"], ["expired", "record_too_old"]] as const) {
    const r = buildGap(meta, kind, reason);
    assert.equal(r.schema, "worklog_record.v4");
    assert.deepEqual(codes(r), []);
    const { schema, kind: k, reason_code, ...rest } = r;
    assert.deepEqual([schema, k, reason_code], ["worklog_record.v4", kind, reason]);
    assert.deepEqual(Object.keys(rest).sort(), ["audience", "created_at_device", "env", "install_id", "key_store", "plugin_build_sha256", "plugin_version", "prev_hash", "rules_sha256", "seq", "tool", "tool_version"]);
  }
});
