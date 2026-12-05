// The v4 past job (LLD 4e): whole-history window, attempt in the id from 2 on, device-only gave_up no_git_email, and the
// ended mark keeps attempt 1 from being made again past the 7-day cleanup.
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { jobId, pastWindow } from "../../../src/jobs/id.js";
import { Ledger } from "../../../src/jobs/ledger.js";
import { endNoGitEmail, makePastJob, nextPastAttempt, pastAttempt } from "../../../src/jobs/past.js";

const K = "a".repeat(64);
const AT = "2026-12-05T10:00:00Z";

test("past job: made once per attempt; no_git_email ends on the device; the mark blocks attempt 1; attempt 2 is new", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-past-")));
  const l = new Ledger(join(root, "jobs"));
  const o = { account_ref: "acct", owl_version: "0.4.0", at: AT };
  const p = { ref: "r".repeat(64), included_on: "2026-12-05", attempt: pastAttempt(root, K) };
  const id1 = makePastJob(l, o, p)!;
  assert.equal(id1, jobId({ account_ref: "acct", project_ref: p.ref, kind: "past", window: pastWindow("2026-12-05") }));
  assert.equal(l.get(id1)?.window.from, "1970-01-01T00:00:00Z");
  assert.equal(makePastJob(l, o, p), undefined, "exists");
  await l.move(id1, "running");
  assert.equal((await endNoGitEmail(l, id1, AT))?.reason, "no_git_email");
  l.prune(Date.parse(AT) + 8 * 86_400_000, 7 * 86_400_000);
  assert.equal(l.get(id1), undefined, "pruned");
  assert.equal(makePastJob(l, o, p), undefined, "the ended mark keeps attempt 1 from being made again");
  assert.equal(nextPastAttempt(root, K), 2);
  const id2 = makePastJob(l, o, { ...p, attempt: pastAttempt(root, K) });
  assert.ok(id2 && id2 !== id1);
  assert.equal(makePastJob(l, { ...o, acked: new Set([id2!]) }, { ...p, ref: p.ref, attempt: 2 }), undefined);
});
