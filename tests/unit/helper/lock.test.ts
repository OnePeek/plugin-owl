// F7: one helper per machine. A live lock turns the second helper away; a dead pid or 30 minutes untouched is stale.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HelperLock } from "../../../src/helper/lock.js";

const file = (): string => HelperLock.fileIn(join(realpathSync(mkdtempSync(join(tmpdir(), "owl-lock-"))), "helper"));

test("F7: the second helper leaves at once while the first holds the lock; release frees it", () => {
  const f = file();
  const a = HelperLock.take(f, { alive: () => true });
  assert.ok(a);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(f, "utf8"))).sort(), ["pid", "started_at", "token"]);
  assert.equal(HelperLock.take(f, { alive: () => true }), undefined);
  a.release();
  assert.ok(HelperLock.take(f, { alive: () => true }));
});

test("F7: a lock whose pid is dead is broken and taken", () => {
  const f = file();
  HelperLock.take(f, { pid: 999_999, alive: () => true });
  const b = HelperLock.take(f, { alive: (pid) => pid !== 999_999 });
  assert.ok(b?.held());
});

test("F7: a lock untouched for 30 minutes is stale; touch keeps it fresh; a lost lock is not released by its old owner", () => {
  const f = file();
  const a = HelperLock.take(f, { alive: () => true })!;
  const old = new Date(Date.now() - 31 * 60_000);
  utimesSync(f, old, old);
  assert.equal(HelperLock.isStale(f, Date.now(), () => true), true);
  assert.equal(a.touch(), true);
  assert.equal(HelperLock.isStale(f, Date.now(), () => true), false);
  utimesSync(f, old, old);
  const b = HelperLock.take(f, { alive: () => true })!;
  assert.equal(a.touch(), false);
  a.release();
  assert.equal(b.held(), true);
});
