// Owl v3 helper by injected fault (LLD section 4c failure catalogue): F1-F5, F7, F9, F12, F17-F20, the flag error, caps,
// ledger rebuild from coverage, the review wait and the project key change. Every port is a fake (tests/helpers/owl-world).
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { test } from "node:test";
import { statusFile } from "../../src/helper/heartbeat.js";
import { HelperLock } from "../../src/helper/lock.js";
import { jobId, pastWindow, projectRef } from "../../src/jobs/id.js";
import { runArgs } from "../../src/run/launch.js";
import { answer, DAY, KEY, world, type World } from "../helpers/owl-world.js";

const MIN = 60_000;
const REF = projectRef(KEY, undefined, "/work/app");
const idOf = (kind: "daily" | "past", window: { from: string; to: string }): string => jobId({ account_ref: "acct-ref-1", project_ref: REF, kind, window });
const PAST = idOf("past", pastWindow("2026-12-01"));
const covered = (w: World, last = "2026-12-03"): void => void (w.server.projects = [{ project_ref: REF, past: "covered", last_daily_date: last, last_hourly_at: null, jobs_today: { daily: 0, past: 0 } }]);
const later = (w: World, ms: number): void => void (w.clock.t += ms);
const states = (w: World): Record<string, string> => Object.fromEntries(w.ledger().scan().jobs.map((j) => [`${j.kind}`, j.state]));
const crash = (stderr: string): { kind: "crash"; code: number; stderr: string; stdout: string } => ({ kind: "crash", code: 1, stderr, stdout: "" });

test("first pass: coverage none makes past and daily jobs, runs them with the exact argv, sends and acks them", async () => {
  const w = world();
  assert.equal(await w.helper().pass({ sessionStart: true }), "done");
  const daily = idOf("daily", { from: "2026-12-01T00:00:00Z", to: "2026-12-04T00:00:00Z" });
  assert.deepEqual(w.outbox.put_.map((p) => p.id), [PAST, daily], "past first, then daily");
  assert.deepEqual(w.runner.calls.map((c) => [c.bin, c.args, c.cwd]), [["/usr/local/bin/claude", runArgs("/work/app", { PATH: "/bin", ONEPEEK_WORKLOG_INTERNAL: "1" }), "/work/app"], ["/usr/local/bin/claude", runArgs("/work/app", { PATH: "/bin", ONEPEEK_WORKLOG_INTERNAL: "1" }), "/work/app"]]);
  for (const c of w.git.calls.filter((a) => a.includes("log"))) {
    assert.ok(c.includes("--fixed-strings") && c.includes("--author=<me@example.test>") && c.includes("--no-merges"));
    for (const bad of ["-p", "--patch", "--all", "--stat", "--format=%B", "--branches"]) assert.ok(!c.includes(bad), bad);
  }
  assert.deepEqual(states(w), { past: "acked", daily: "acked" });
  assert.equal(w.local.projectKey(), KEY);
  assert.equal(w.server.bodies[0]?.state, "working");
});

test("F2 + F17: a lost receipt stays queued, then coverage's acked ids end it; it is never made again", async () => {
  const w = world();
  covered(w, "2026-11-30");
  w.outbox.answer = () => "later";
  await w.helper().pass({ sessionStart: true });
  const id = w.outbox.put_[0]!.id;
  assert.equal(w.ledger().get(id)?.state, "queued");
  later(w, 16 * MIN);
  await w.helper().pass();
  assert.equal(w.ledger().get(id)?.state, "queued", "F17/F1: retried, never dropped");
  w.server.acked = [id];
  covered(w, "2026-12-03");
  later(w, 16 * MIN);
  await w.helper().pass();
  assert.equal(w.ledger().get(id)?.state, "acked");
  assert.equal(w.runner.calls.length, 1);
});

test("F12: a past job that ended only on the device (refused) stays ended after the 7-day prune; it never runs again", async () => {
  const w = world();
  w.outbox.answer = () => ({ refused: "unknown_build" });
  await w.helper().pass({ sessionStart: true });
  assert.equal(w.ledger().get(PAST)?.state, "gave_up");
  const runs = w.runner.calls.length;
  for (const step of [8 * DAY, 16 * MIN, 7 * DAY]) {
    later(w, step); // the server still says past "none": it never stored the refused report
    await w.helper().pass();
  }
  assert.equal(w.ledger().get(PAST), undefined, "the ended job itself is pruned");
  assert.equal(w.outbox.put_.filter((p) => p.id === PAST).length, 1, "the past report is not made again");
  assert.ok(!w.ledger().scan().jobs.some((j) => j.kind === "past"));
  assert.ok(w.runner.calls.length - runs <= 3, "only daily runs followed");
});

test("F4: a deleted ledger is rebuilt from coverage: acked jobs are not made again, missing ones are", async () => {
  const w = world();
  await w.helper().pass({ sessionStart: true });
  rmSync(w.paths.jobsDir, { recursive: true });
  covered(w);
  w.server.acked = [PAST];
  const runs = w.runner.calls.length;
  const puts = w.outbox.put_.length;
  later(w, 16 * MIN);
  await w.helper().pass();
  // v4 heartbeat order: the past job is written from local facts before the heartbeat (the last answer had it uncovered);
  // the answer's acked ids end it at once, unrun and unsent. Daily up to yesterday is covered: no daily.
  assert.deepEqual(w.ledger().scan().jobs.map((j) => [j.id, j.kind, j.state, j.attempts]), [[PAST, "past", "acked", 0]], "past covered, daily up to yesterday covered: nothing to run");
  assert.equal(w.runner.calls.length, runs, "nothing ran again");
  assert.equal(w.outbox.put_.length, puts, "nothing was sent again");
  rmSync(w.paths.jobsDir, { recursive: true, force: true });
  w.server.projects = [];
  w.server.acked = [];
  later(w, 16 * MIN);
  await w.helper().pass();
  assert.deepEqual(Object.keys(states(w)).sort(), ["daily", "past"], "coverage lost too: made again with the same ids (server dedupes)");
  assert.ok(w.ledger().get(PAST));
});

test("F5 + decision 688: hangs are retried after 1 h, 6 h and the next day, then end gave_up attempts_exhausted (4 runs)", async () => {
  const w = world();
  covered(w, "2026-12-02");
  w.runner.ends = [{ kind: "timeout" }, { kind: "timeout" }, { kind: "timeout" }, { kind: "timeout" }];
  await w.helper().pass({ sessionStart: true });
  const job = () => w.ledger().scan().jobs[0]!;
  assert.deepEqual([job().state, job().attempts, job().next_try, job().last_error], ["due", 1, "2026-12-04T10:00:00Z", "timeout"]);
  later(w, 30 * MIN);
  await w.helper().pass();
  assert.equal(w.runner.calls.length, 1, "not before its next try");
  later(w, 30 * MIN);
  await w.helper().pass();
  assert.deepEqual([job().attempts, job().next_try], [2, "2026-12-04T16:00:00Z"]);
  later(w, 6 * 60 * MIN);
  await w.helper().pass();
  assert.deepEqual([job().attempts, job().next_try], [3, "2026-12-05T00:00:00Z"]);
  w.clock.t = Date.parse("2026-12-05T00:01:00Z");
  await w.helper().pass();
  assert.equal(w.runner.calls.length, 4);
  assert.deepEqual(w.outbox.put_.map((p) => p.report), [{ outcome: "gave_up", reason: "attempts_exhausted" }]);
  assert.equal(job().state, "acked");
  covered(w, "2026-12-05");
  later(w, DAY);
  await w.helper().pass();
  assert.equal(w.runner.calls.length, 4, "never a retry loop");
});

test("F9: claude missing keeps the job due with its attempts, stops runs for the server day and shows Problem", async () => {
  const w = world();
  covered(w, "2026-12-02");
  await w.helper({ run: { runner: w.runner.fn, claude: () => undefined, env: {}, templates: { past: "{{CHATS}}", daily: "{{CHATS}}" }, reported: () => [] } }).pass({ sessionStart: true });
  const j = w.ledger().scan().jobs[0]!;
  assert.deepEqual([j.state, j.attempts, j.last_error], ["due", 0, "claude_not_found"]);
  later(w, 2 * 60 * MIN);
  await w.helper().pass();
  assert.equal(w.runner.calls.length, 0, "found again, but not today");
  assert.deepEqual([w.server.bodies[1]?.state, w.server.bodies[1]?.reason], ["problem", "claude_not_found"]);
  w.clock.t = Date.parse("2026-12-05T08:00:00Z");
  await w.helper().pass();
  assert.equal(w.runner.calls.length, 1, "the next day runs");
});

test("F9: a usage limit or signed-out claude counts its run but not its attempt", async () => {
  const w = world();
  covered(w, "2026-12-02");
  w.runner.ends = [crash("Claude AI usage limit reached")];
  await w.helper().pass({ sessionStart: true });
  const j = w.ledger().scan().jobs[0]!;
  assert.deepEqual([j.state, j.attempts, j.last_error], ["due", 0, "claude_usage_limit"]);
});

test("flag error: Claude Code refusing a flag ends the job gave_up update_needed, sent, never retried", async () => {
  const w = world();
  covered(w, "2026-12-02");
  w.runner.ends = [crash("error: unknown option '--restricted'")];
  await w.helper().pass({ sessionStart: true });
  assert.deepEqual(w.outbox.put_.map((p) => p.report), [{ outcome: "gave_up", reason: "update_needed" }]);
  assert.equal(w.ledger().scan().jobs[0]?.reason, "update_needed");
  later(w, 16 * MIN);
  await w.helper().pass();
  assert.equal(w.server.bodies[1]?.reason, "update_needed");
  assert.equal(w.server.bodies[1]?.gave_up_jobs, 1);
});

test("F12: a refused report ends gave_up server_refused with the code, counted in the heartbeat", async () => {
  const w = world();
  covered(w, "2026-12-02");
  w.outbox.answer = () => ({ refused: "unknown_build" });
  await w.helper().pass({ sessionStart: true });
  const j = w.ledger().scan().jobs[0]!;
  assert.deepEqual([j.state, j.reason, j.last_error], ["gave_up", "server_refused", "unknown_build"]);
  later(w, 16 * MIN);
  await w.helper().pass();
  assert.equal(w.server.bodies[1]?.gave_up_jobs, 1);
  assert.equal(w.runner.calls.length, 1);
});

test("F3: a run cut off by a crash goes back to due and runs again; a written report already stored moves on", async () => {
  const w = world();
  covered(w, "2026-12-02");
  w.server.next = { kind: "offline" };
  await w.helper().pass({ sessionStart: true });
  w.server.next = undefined;
  later(w, 16 * MIN);
  await w.helper().pass(); // makes the job, runs it, acks it
  const id = w.ledger().scan().jobs[0]!.id;
  assert.equal(w.ledger().get(id)?.state, "acked");
  // A second world for the crash: the job file says running.
  const v = world();
  covered(v, "2026-12-02");
  v.outbox.answer = () => "later";
  v.server.next = { kind: "offline" };
  await v.helper().pass({ sessionStart: true });
  v.server.next = undefined;
  covered(v, "2026-12-02");
  const l = v.ledger();
  later(v, 16 * MIN);
  v.runner.ends = [{ kind: "timeout" }];
  await v.helper().pass();
  const jid = l.scan().jobs[0]!.id;
  await l.move(jid, "running");
  later(v, 2 * 60 * MIN);
  await v.helper().pass();
  assert.equal(l.get(jid)?.state, "queued", "recovered to due, run again, written and queued");
});

test("F18: a full disk while writing the report shows Problem disk_full and leaves the job to run again", async () => {
  const w = world();
  w.server.interval = 300; // the local stack's cadence (LLD 4e): passes 5 minutes apart, so the next one at +16 min works
  covered(w, "2026-12-02");
  w.outbox.failPut = Object.assign(new Error("no space"), { code: "ENOSPC" });
  assert.equal(await w.helper().pass({ sessionStart: true }), "done");
  later(w, 16 * MIN);
  w.outbox.failPut = undefined;
  await w.helper().pass();
  assert.equal(w.server.bodies[1]?.reason, "disk_full");
  assert.equal(w.runner.calls.length, 2, "written without a stored report: run again");
  assert.equal(w.ledger().scan().jobs[0]?.state, "acked");
});

test("F19: a job written by another Owl version is run again by the new one", async () => {
  const w = world();
  w.server.interval = 300; // the local stack's cadence (LLD 4e): passes 5 minutes apart, so the next one at +16 min works
  covered(w, "2026-12-02");
  w.server.next = { kind: "offline" };
  await w.helper().pass({ sessionStart: true });
  w.server.next = undefined;
  w.runner.ends = [{ kind: "answer", stdout: answer([{ topic: "highlight", text: "Shipped the search page.", ask_user: true }]) }];
  later(w, 16 * MIN);
  await w.helper().pass(); // flagged: waits for review, job written
  const id = w.ledger().scan().jobs[0]!.id;
  assert.equal(w.ledger().get(id)?.state, "written");
  w.waiting.remove(id);
  w.local.version = "0.4.0";
  later(w, 16 * MIN);
  await w.helper().pass();
  assert.equal(w.runner.calls.length, 2);
  assert.equal(w.ledger().get(id)?.owl_version, "0.4.0");
});

test("F20: windows use the server clock, never a wrong laptop clock", async () => {
  const w = world("2026-12-04T09:00:00Z", 3 * DAY);
  covered(w, "2026-12-01");
  w.server.next = undefined;
  await w.helper().pass({ sessionStart: true });
  assert.deepEqual(w.outbox.put_.length, 1);
  assert.deepEqual(w.ledger().scan().jobs[0]?.window, { from: "2026-12-02T00:00:00Z", to: "2026-12-04T00:00:00Z" });
});

test("F7: while a live helper holds the lock a second pass does nothing", async () => {
  const w = world();
  const held = HelperLock.take(HelperLock.fileIn(w.paths.helperDir), { alive: () => true });
  assert.equal(await w.helper().pass({ sessionStart: true }), "busy");
  assert.equal(w.server.bodies.length, 0);
  held?.release();
});

test("R6 caps: 7 projects, one pass: 5 past runs and 5 daily runs (LLD 4e)", async () => {
  const w = world();
  w.local.projects = () => Array.from({ length: 7 }, (_, i) => ({ root: `/work/p${i}`, included_on: "2026-12-01" }));
  await w.helper().pass({ sessionStart: true });
  const ran = w.outbox.put_.map((p) => w.ledger().get(p.id)?.kind);
  assert.deepEqual([ran.filter((k) => k === "past").length, ran.filter((k) => k === "daily").length], [5, 5]);
  assert.equal(w.runner.calls.length, 10);
});

test("review: flagged daily items wait sealed (waiting_review); after 7 days unanswered they are a No", async () => {
  const w = world();
  covered(w, "2026-12-02");
  w.runner.ends = [{ kind: "answer", stdout: answer([{ topic: "highlight", text: "Shipped the search page.", ask_user: false }, { topic: "skill", text: "Led the data model change.", ask_user: true }]) }];
  await w.helper().pass({ sessionStart: true });
  const id = w.ledger().scan().jobs[0]!.id;
  assert.equal(w.ledger().get(id)?.state, "written");
  assert.equal(w.waiting.get(id)?.state, "waiting_review");
  assert.equal(w.outbox.put_.length, 0);
  later(w, 16 * MIN);
  await w.helper().pass();
  assert.equal(w.server.bodies[1]?.waiting_review, 1);
  w.clock.t += 8 * DAY;
  covered(w, "2026-12-11");
  await w.helper().pass();
  assert.deepEqual(w.outbox.put_.find((p) => p.id === id)?.report, { outcome: "insights", items: [{ topic: "highlight", text: "Shipped the search page.", ask_user: false }], skills: ["TypeScript"] });
  assert.equal(w.waiting.get(id), undefined);
});

test("paused: the heartbeat says paused and nothing runs; signed out: nothing at all", async () => {
  const w = world();
  w.local.isPaused = true;
  await w.helper().pass({ sessionStart: true });
  assert.equal(w.server.bodies[0]?.state, "paused");
  assert.equal(w.runner.calls.length, 0);
  w.local.signedIn = false;
  later(w, 16 * MIN);
  assert.equal(await w.helper().pass(), "signed_out");
  assert.equal(w.server.bodies.length, 1);
});

test("a new project key: refs are made again and open jobs of the old refs are dropped", async () => {
  const w = world();
  covered(w, "2026-12-02");
  w.outbox.answer = () => "later";
  await w.helper().pass({ sessionStart: true });
  const old = w.ledger().scan().jobs[0]!.id;
  w.server.key = Buffer.alloc(32, 9).toString("base64url");
  w.server.projects = [];
  later(w, 16 * MIN);
  await w.helper().pass();
  assert.equal(w.ledger().get(old)?.state, "queued", "a queued report is the sender's: it is not dropped");
  const fresh = w.ledger().scan().jobs.filter((j) => j.id !== old);
  assert.ok(fresh.length === 2 && fresh.every((j) => j.project_ref === projectRef(w.server.key, undefined, "/work/app")));
});

test("heartbeat: 429 waits for Retry-After; a disconnected install ends the pass", async () => {
  const w = world();
  w.server.next = { kind: "wait", retryAfterMs: 40 * MIN };
  await w.helper().pass({ sessionStart: true });
  later(w, 20 * MIN);
  await w.helper().pass({ sessionStart: true });
  assert.equal(w.server.bodies.length, 1, "not before Retry-After, even at a session start");
  w.server.next = { kind: "disconnected" };
  later(w, 30 * MIN);
  assert.equal(await w.helper().pass(), "disconnected");
});

const UNKNOWN = { kind: "answer" as const, stdout: JSON.stringify({ type: "result", is_error: false, structured_output: { items: [], skills: [], author_unknown: true } }) };
const CK = "c".repeat(64);
const readStatus = (w: World): { due_jobs: number; gave_up_jobs: number; projects?: { project_ref: string; past_waiting?: string; email_wanted?: boolean }[] } => JSON.parse(readFileSync(statusFile(w.paths.helperDir), "utf8"));

/** The local's v4 email ports: a choice key for /work/app and the picks the hook's PostToolUse leaves. */
function emailPorts(w: World): { picks: { root: string; key: string }[]; offers: unknown[] } {
  const o = { picks: [] as { root: string; key: string }[], offers: [] as unknown[] };
  w.local.choiceKey = (root) => (root === "/work/app" ? CK : undefined);
  w.local.emailPicks = () => o.picks;
  w.local.dropEmailPick = (k) => void (o.picks = o.picks.filter((p) => p.key !== k));
  w.local.saveEmailOffer = (offer) => void o.offers.push(offer);
  return o;
}

test("LLD 4e author unknown: the past job ends gave_up no_git_email on the device only and waits; no rerun; a picked email makes attempt 2, which runs and is sent", async () => {
  const w = world();
  w.server.projects = [{ project_ref: REF, past: "none", last_daily_date: "2026-12-03", last_hourly_at: null, jobs_today: { daily: 0, past: 0 } }];
  const e = emailPorts(w);
  w.runner.ends = [UNKNOWN];
  await w.helper().pass({ sessionStart: true });
  const past = w.ledger().get(PAST)!;
  assert.deepEqual([past.state, past.reason], ["gave_up", "no_git_email"]);
  assert.deepEqual(w.outbox.put_, [], "no report: server coverage stays none");
  let st = readStatus(w);
  assert.deepEqual(st.projects?.map((p) => [p.past_waiting, p.email_wanted]), [["no_git_email", true]]);
  assert.equal(st.gave_up_jobs, 0, "a wait for the email is not a gave-up");
  later(w, 16 * MIN);
  await w.helper().pass({ sessionStart: true });
  assert.equal(w.runner.calls.length, 1, "attempt 1 is not made again");
  assert.equal(w.server.bodies.at(-1)?.projects?.[0]?.past_waiting, "no_git_email");
  e.picks.push({ root: "/work/app", key: CK });
  w.runner.ends = [{ kind: "answer", stdout: answer([{ topic: "highlight", text: "Built the search page", ask_user: false }]) }];
  later(w, 16 * MIN);
  await w.helper().pass({ sessionStart: true });
  const second = jobId({ account_ref: "acct-ref-1", project_ref: REF, kind: "past", window: pastWindow("2026-12-01"), attempt: 2 });
  assert.notEqual(second, PAST);
  assert.equal(w.runner.calls.length, 2);
  assert.equal(w.ledger().get(second)?.state, "acked", "attempt 2 ran and was sent");
  assert.deepEqual(e.picks, [], "the pick's flag goes");
  st = readStatus(w);
  assert.deepEqual(st.projects?.map((p) => [p.past_waiting, p.email_wanted]), [[undefined, false]]);
});

test("LLD 4e: a daily run with author_unknown and no items is sent empty (the day moves on) and the project waits for the email", async () => {
  const w = world();
  covered(w, "2026-12-02");
  w.runner.ends = [UNKNOWN];
  await w.helper().pass({ sessionStart: true });
  assert.deepEqual(w.outbox.put_.map((p) => p.report), [{ outcome: "empty" }]);
  assert.equal(readStatus(w).projects?.[0]?.email_wanted, true);
  later(w, 16 * MIN);
  await w.helper().pass();
  assert.equal(w.server.bodies.at(-1)?.projects?.[0]?.past_waiting, "no_git_email");
});

test("LLD 4e git-emails: fetched by the helper at most once a server day while a project waits, saved sealed; none while nothing waits", async () => {
  const w = world();
  const e = emailPorts(w);
  let calls = 0;
  w.server.gitEmails = async () => (calls++, { kind: "ok", github: "connected", emails: ["1+me@users.noreply.github.com"] });
  covered(w, "2026-12-03");
  await w.helper().pass({ sessionStart: true });
  assert.equal(calls, 0, "nothing waits: no call");
  covered(w, "2026-12-02");
  w.runner.ends = [UNKNOWN];
  later(w, 16 * MIN);
  await w.helper().pass({ sessionStart: true });
  later(w, 16 * MIN);
  await w.helper().pass({ sessionStart: true });
  assert.equal(calls, 1, "once a server day");
  assert.deepEqual(e.offers, [{ date: "2026-12-04", github: "connected", emails: ["1+me@users.noreply.github.com"] }]);
  w.clock.t = Date.parse("2026-12-05T09:00:00Z");
  covered(w, "2026-12-04");
  await w.helper().pass({ sessionStart: true });
  assert.equal(calls, 2, "the next day again");
});

test("LLD 4e heartbeat order: the past job is written before the first heartbeat (counted in due_jobs and projects); a covered project drops it", async () => {
  const w = world();
  w.local.key = KEY;
  covered(w, "2026-12-03");
  w.outbox.answer = () => "later";
  await w.helper().pass({ sessionStart: true });
  assert.equal(w.server.bodies[0]?.due_jobs, 1, "the past job is counted");
  assert.equal(w.server.bodies[0]?.projects?.[0]?.due, 1);
  assert.notEqual(w.ledger().get(PAST)?.state, "running");
  assert.equal(w.runner.calls.length, 0, "the server covers it: dropped by coverage sync, never run");
  assert.ok(!w.outbox.put_.some((p) => p.id === PAST));
  const fresh = world();
  fresh.local.key = KEY;
  fresh.server.projects = [{ project_ref: REF, past: "none", last_daily_date: "2026-12-03", last_hourly_at: null, jobs_today: { daily: 0, past: 0 } }];
  await fresh.helper().pass({ sessionStart: true });
  assert.equal(fresh.server.bodies[0]?.due_jobs, 1);
  assert.equal(fresh.ledger().get(PAST)?.state, "acked", "not covered: it runs in the same pass");
});
