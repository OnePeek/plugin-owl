// Schema 4 build: one report per job, field by field, valid and signable. Invented data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildContent, jobContent, type BuildMeta } from "../../../src/record/build.js";
import { validateRecord } from "../../../src/record/schema.js";
import { firstBadSeq, GENESIS, signRecord } from "../../../src/sign/chain.js";
import { generateSoftwareKey, softwareSigner } from "../../../src/sign/keys.js";

const H = "a".repeat(64);
const meta: BuildMeta = { tool: "claude_code", env: "local", install_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", seq: 1, prev_hash: GENESIS, created_at_device: "2026-12-04T10:00:00Z", key_store: "software", plugin_version: "0.4.0", plugin_build_sha256: H, rules_sha256: H, tool_version: "2.0.0" };
const job = { id: "b".repeat(64), kind: "daily" as const, project_ref: "c".repeat(64), window: { from: "2026-12-03T00:00:00Z", to: "2026-12-04T00:00:00Z" } };

test("v4 build: insights carry items (asked from ask_user) and skills; the record validates", () => {
  const c = jobContent(job, { outcome: "insights", items: [{ topic: "highlight", text: "Built a retry queue for uploads.", ask_user: true }], skills: ["TypeScript"] }, "insights-1");
  const r = buildContent(meta, c);
  assert.equal(r.schema, "worklog_record.v4");
  assert.deepEqual([r.kind, r.job_id, r.outcome, r.project_ref, r.consent_version], ["daily", job.id, "insights", job.project_ref, "insights-1"]);
  assert.deepEqual(r.items, [{ topic: "highlight", text: "Built a retry queue for uploads.", asked: true }]);
  assert.deepEqual(r.skills, ["TypeScript"]);
  assert.deepEqual(validateRecord(r), []);
});

test("v4 build: empty and gave_up carry no content; insights with no items become empty", () => {
  const e = buildContent(meta, jobContent({ ...job, kind: "past" }, { outcome: "empty" }, "insights-1"));
  assert.equal(e.items, undefined);
  assert.deepEqual(validateRecord(e), []);
  const g = buildContent(meta, jobContent(job, { outcome: "gave_up", reason: "attempts_exhausted" }, "insights-1"));
  assert.deepEqual([g.outcome, g.reason, g.items], ["gave_up", "attempts_exhausted", undefined]);
  assert.deepEqual(validateRecord(g), []);
  assert.equal(jobContent(job, { outcome: "insights", items: [], skills: ["Go"] }, "v").outcome, "empty");
});

test("v4 build: a v4 record signs and links into a chain after a v3 one", () => {
  const s = softwareSigner(generateSoftwareKey("Ed25519"));
  const v3 = signRecord(buildContent(meta, { kind: "project_choice", project_ref: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", included: true, consent_version: "insights-1" }), s);
  const v4 = signRecord(buildContent({ ...meta, seq: 2, prev_hash: v3.record_hash }, jobContent(job, { outcome: "empty" }, "insights-1")), s);
  assert.equal(firstBadSeq([v3, v4], s.publicJwk), undefined);
});
