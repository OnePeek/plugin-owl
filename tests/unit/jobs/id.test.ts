// Job id, project ref and server-clock windows (LLD 4c, decision 679; F8, F20).
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test } from "node:test";
import { dailyWindow, hourlyWindow, jobId, normaliseOrigin, pastWindow, projectRef } from "../../../src/jobs/id.js";

const KEY = Buffer.alloc(32, 7).toString("base64url");
const W = { from: "2026-11-19T00:00:00Z", to: "2026-11-20T00:00:00Z" };

test("job id: sha256 of RFC 8785 {account_ref, project_ref, kind, window}", () => {
  const want = createHash("sha256").update(`{"account_ref":"a","kind":"daily","project_ref":"p","window":{"from":"${W.from}","to":"${W.to}"}}`).digest("hex");
  assert.equal(jobId({ account_ref: "a", project_ref: "p", kind: "daily", window: W }), want);
});

test("F8: two laptops make the same daily and past id, but different hourly ids", () => {
  for (const kind of ["daily", "past"] as const) assert.equal(jobId({ account_ref: "a", project_ref: "p", kind, window: W, install_id: "i1" }), jobId({ account_ref: "a", project_ref: "p", kind, window: W, install_id: "i2" }));
  const h = { account_ref: "a", project_ref: "p", kind: "hourly" as const, window: hourlyWindow(Date.parse("2026-11-19T10:20:00Z")) };
  assert.notEqual(jobId({ ...h, install_id: "i1" }), jobId({ ...h, install_id: "i2" }));
  assert.notEqual(jobId({ ...h, install_id: "i1" }), jobId({ ...h, kind: "daily", install_id: "i1" }));
});

test("project ref: origin normalised as the contract says", () => {
  const same = ["https://GitHub.com/Me/Shop.git", "https://user:pw@github.com/Me/Shop/", "git@github.com:Me/Shop.git", "ssh://git@github.com/Me/Shop", "github.com/Me/Shop.git/"];
  for (const u of same) assert.equal(normaliseOrigin(u), "github.com/Me/Shop", u);
  const ref = projectRef(KEY, same[0], "/work/shop");
  assert.match(ref, /^[0-9a-f]{64}$/);
  assert.equal(ref, createHmac("sha256", Buffer.alloc(32, 7)).update("github.com/Me/Shop").digest("hex"));
  for (const u of same) assert.equal(projectRef(KEY, u, "/elsewhere"), ref);
  assert.equal(projectRef(KEY, undefined, "/work/shop"), createHmac("sha256", Buffer.alloc(32, 7)).update("/work/shop").digest("hex"));
  assert.notEqual(projectRef(Buffer.alloc(32, 8).toString("base64url"), same[0], "/x"), ref);
});

test("F20: windows come from the server clock and dates, whatever the laptop says", () => {
  assert.deepEqual(hourlyWindow(Date.parse("2026-11-19T10:59:59.900Z")), { from: "2026-11-19T10:00:00Z", to: "2026-11-19T11:00:00Z" });
  assert.deepEqual(dailyWindow("2026-11-20", "2026-11-17", "2026-11-01"), { from: "2026-11-18T00:00:00Z", to: "2026-11-20T00:00:00Z" });
  assert.deepEqual(dailyWindow("2026-11-20", null, "2026-11-19"), W);
  assert.equal(dailyWindow("2026-11-20", "2026-11-19", "2026-11-01"), undefined);
  assert.equal(dailyWindow("2026-11-20", null, "2026-11-20"), undefined);
  assert.deepEqual(pastWindow("2026-11-20"), { from: "1970-01-01T00:00:00Z", to: "2026-11-20T00:00:00Z" }, "LLD 4e: whole history");
  const b = { account_ref: "a", project_ref: "r", kind: "past" as const, window: pastWindow("2026-11-20") };
  assert.equal(jobId({ ...b, attempt: 1 }), jobId(b), "attempt 1 keeps the section 4c id");
  assert.notEqual(jobId({ ...b, attempt: 2 }), jobId(b), "attempt 2 is a new id");
  assert.notEqual(jobId({ ...b, attempt: 3 }), jobId({ ...b, attempt: 2 }));
  for (const w of [hourlyWindow(Date.now()), pastWindow("2026-01-01")]) for (const v of [w.from, w.to]) assert.match(v, /^\d{4}-\d{2}-\d{2}T\d{2}:00:00Z$/);
});
