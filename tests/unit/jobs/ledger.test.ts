// The job ledger (LLD 4c): exclusive create, legal moves only, damaged files removed (F4), crash leftovers cleared (F3),
// a full disk leaves no partial file (F18), ended jobs pruned after 7 days; and the caps and retry schedule (R6).
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HELPER } from "../../../src/config.js";
import { nextTry, RunCaps } from "../../../src/jobs/caps.js";
import { Ledger, type NewJob } from "../../../src/jobs/ledger.js";
import { canMove } from "../../../src/jobs/states.js";

const dir = (): string => realpathSync(mkdtempSync(join(tmpdir(), "owl-ledger-")));
const ID = (n: number): string => n.toString(16).padStart(64, "0");
const job = (n: number): NewJob => ({ id: ID(n), kind: "daily", project_ref: "a".repeat(64), window: { from: "2026-12-01T00:00:00Z", to: "2026-12-02T00:00:00Z" }, next_try: "2026-12-02T00:00:00Z", owl_version: "0.3.0", made_at: "2026-12-02T00:00:00Z" });

test("ledger: one maker wins an id; the job starts due with no attempts", () => {
  const l = new Ledger(join(dir(), "jobs"));
  assert.equal(l.create(job(1)), true);
  assert.equal(l.create(job(1)), false);
  assert.deepEqual([l.get(ID(1))?.state, l.get(ID(1))?.attempts, l.get(ID(1))?.format], ["due", 0, 1]);
});

test("ledger: only legal moves; ended jobs carry ended_at and never move again", async () => {
  const l = new Ledger(join(dir(), "jobs"));
  l.create(job(1));
  assert.equal(await l.move(ID(1), "queued"), undefined, "due -> queued skips written");
  assert.equal((await l.move(ID(1), "running"))?.state, "running");
  assert.equal((await l.move(ID(1), "running", { attempts: 1 }))?.attempts, 1, "a patch without a move");
  assert.equal((await l.move(ID(1), "written", { outcome: "empty" }))?.outcome, "empty");
  assert.equal((await l.move(ID(1), "queued"))?.state, "queued");
  const acked = await l.move(ID(1), "acked", {}, "2026-12-02T01:00:00Z");
  assert.equal(acked?.ended_at, "2026-12-02T01:00:00Z");
  assert.equal(await l.move(ID(1), "due"), undefined);
  assert.equal(await l.move(ID(1), "acked"), undefined, "an ended job is not written again");
  assert.equal(canMove("queued", "gave_up"), true);
  assert.equal(canMove("due", "gave_up"), false);
});

test("F4: a damaged or other-format job file is removed by repair; F3: temp leftovers go", () => {
  const d = join(dir(), "jobs");
  const l = new Ledger(d);
  l.create(job(1));
  writeFileSync(join(d, `${ID(2)}.json`), "{not json");
  writeFileSync(join(d, `${ID(3)}.json`), JSON.stringify({ ...job(3), format: 99, state: "due", attempts: 0 }));
  writeFileSync(join(d, `${ID(4)}.123.abcd.tmp`), "half");
  assert.deepEqual(l.scan().damaged.sort(), [ID(2), ID(3)]);
  assert.equal(l.repair(), 2);
  assert.deepEqual(readdirSync(d), [`${ID(1)}.json`]);
});

test("F18: a full disk fails the create and the move, with no partial file and the old job intact", async () => {
  const d = join(dir(), "jobs");
  let full = false;
  const l = new Ledger(d, { write: (f, data) => (full ? (() => { const e = new Error("full") as NodeJS.ErrnoException; e.code = "ENOSPC"; throw e; })() : writeFileSync(f, data, { flag: "wx" })) });
  l.create(job(1));
  full = true;
  assert.throws(() => l.create(job(2)), /full/);
  await assert.rejects(l.move(ID(1), "running"), /full/);
  assert.deepEqual(readdirSync(d).filter((n) => !n.endsWith(".lock")), [`${ID(1)}.json`]);
  assert.equal(l.get(ID(1))?.state, "due");
});

test("ledger: ended jobs are pruned after 7 days, open ones stay; wipe removes all", async () => {
  const l = new Ledger(join(dir(), "jobs"));
  l.create(job(1));
  l.create(job(2));
  await l.move(ID(1), "dropped", {}, "2026-12-01T00:00:00Z");
  l.prune(Date.parse("2026-12-09T00:00:01Z"), HELPER.keepMs);
  assert.deepEqual(l.scan().jobs.map((j) => j.id), [ID(2)]);
  l.wipe();
  assert.deepEqual(l.scan(), { jobs: [], damaged: [] });
});

test("decision 688: first run + 3 retries after 1 h, 6 h and the next server day, then none", () => {
  const now = Date.parse("2026-12-04T10:30:00Z");
  assert.equal(nextTry(1, now), "2026-12-04T11:30:00Z");
  assert.equal(nextTry(2, now), "2026-12-04T16:30:00Z");
  assert.equal(nextTry(3, now), "2026-12-05T00:00:00Z");
  assert.equal(nextTry(4, now), undefined);
});

test("R6: 5 daily and 1 past run per machine per server day, under both the device and the server count", () => {
  const caps = RunCaps.in(dir());
  const none = { daily: 0, past: 0 };
  for (let i = 0; i < 5; i++) {
    assert.equal(caps.allows("daily", "2026-12-04", none), true);
    caps.count("daily", "2026-12-04");
  }
  assert.equal(caps.allows("daily", "2026-12-04", none), false);
  assert.equal(caps.allows("daily", "2026-12-05", none), true, "a new server day");
  assert.equal(caps.allows("past", "2026-12-05", { daily: 0, past: 1 }), false, "deleting local files does not reset the server's count");
  caps.count("past", "2026-12-05");
  assert.equal(caps.allows("past", "2026-12-05", none), false);
  caps.stop("claude_usage_limit", "2026-12-05");
  assert.equal(caps.allows("daily", "2026-12-05", none), false, "F9: no new run that day");
  assert.equal(caps.stopped("2026-12-06"), undefined);
});

test("ledger wait (LLD 4d): a due job keeps its no_git_email wait until it moves on or the patch clears it; a bad wait is damage", async () => {
  const d = join(dir(), "jobs");
  const l = new Ledger(d);
  l.create(job(1));
  assert.equal((await l.move(ID(1), "due", { wait: "no_git_email" }))?.wait, "no_git_email", "set on a due job, without a move");
  assert.equal((await l.move(ID(1), "due", { attempts: 0 }))?.wait, "no_git_email", "kept when the patch does not name it");
  assert.equal(l.get(ID(1))?.state, "due", "never ended for it");
  assert.equal((await l.move(ID(1), "due", { wait: undefined }))?.wait, undefined, "cleared when the patch names it");
  await l.move(ID(1), "due", { wait: "no_git_email" });
  const running = await l.move(ID(1), "running");
  assert.equal(running?.state, "running");
  assert.equal("wait" in (running ?? {}), false, "any other state drops it");
  l.create(job(2));
  const file = join(d, readdirSync(d).find((n) => n.startsWith(ID(2)))!);
  writeFileSync(file, JSON.stringify({ ...l.get(ID(2)), wait: "no_coffee" }));
  assert.equal(l.get(ID(2)), undefined, "an unknown wait is not a job");
});
