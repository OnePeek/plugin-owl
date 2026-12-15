// `owl_status` (LLD 4d, D3, journey matrix J1-J22): each state gives its exact lines, the answer never holds an email or a
// path, no call reaches the network, and 200 calls stay under the 50 ms p95 budget. Throwaway folders only.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { performance } from "node:perf_hooks";
import { owlStatus, NOT_CONNECTED_TOOL, OFF_EVERYWHERE, OFF_HERE, INSIGHTS_OFF, REVIEW_NEXT } from "../../src/mcp/status.js";
import { WaitingStore } from "../../src/jobs/waiting.js";
import { projectOf } from "../../src/project/key.js";
import { setChoice } from "../../src/project/choices.js";
import { noEmailDir, projectKey, projectRefsDir, readState, writeBinding } from "../../src/state/store.js";
import { FORMAT_REFUSED, NEEDS_RESET, PAUSED_EVERYWHERE, PAUSED_HERE, REVOKED, UNFINISHED } from "../../src/words/state.js";
import { status as statusCommand } from "../../src/cli/commands.js";
import { send } from "../../src/cli/engine.js";
import { noteFailure } from "../../src/status/history.js";
import { boxOf } from "../helpers/draft.js";
import { connectViaLoopback, makeEnv, type Env } from "../helpers/env.js";
import { writeState } from "../helpers/state.js";

const EMAIL = "person@example.test";
const DAY = "2026-11-20"; // the test clock's day (T0 10:00 UTC)
const CONNECTED = "OnePeek Owl: connected to OnePeek on this computer.";
const NEXT_DAILY = "Next daily report: 2026-11-21 00:00 UTC, at the first chat after that.";
const NEXT_HOURLY = "Next hourly note: after about an hour of work and 3 finished turns in a chat here.";
const sent = (notes: number, reports: number, waiting = 0): string => `Sent (last 7 days): ${notes} ${notes === 1 ? "note" : "notes"}, ${reports} ${reports === 1 ? "report" : "reports"}. Waiting to send: ${waiting}. Waiting for your review: 0.`;

interface World {
  env: Env;
  dir: string;
  label: string;
  status(): string;
}

/** A connected device (with an account email the answer must never show) and one project folder. */
async function world(o: { connected?: boolean } = {}): Promise<World> {
  const env = await makeEnv({ connected: false });
  env.server.accountEmail = EMAIL;
  if (o.connected !== false) assert.ok(await connectViaLoopback(env, true));
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-status-proj-")));
  const w: World = {
    env,
    dir,
    label: "",
    status: () => noNetwork(() => owlStatus({ paths: env.ctx.paths, projectDir: dir, now: env.clock.now })),
  };
  return w;
}

function include(w: World, yes = true): void {
  const p = projectOf(w.dir)!;
  const c = setChoice(boxOf(w.env.ctx), p, yes, w.env.clock.now);
  w.label = c.label ?? "";
}

/** Any fetch during the call fails the test. */
function noNetwork<T>(fn: () => T): T {
  const real = globalThis.fetch;
  globalThis.fetch = (() => {
    throw new Error("owl_status reached the network");
  }) as typeof fetch;
  try {
    return fn();
  } finally {
    globalThis.fetch = real;
  }
}

function job(w: World, name: string, j: Record<string, unknown>): void {
  const dir = join(w.env.ctx.paths.root, "jobs");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name.repeat(64).slice(0, 64)}.json`), JSON.stringify(j));
}

function clean(out: string, w: World): void {
  assert.ok(!out.includes(EMAIL), "no email");
  assert.ok(!out.includes("@example"), "no email");
  assert.ok(!out.includes(w.dir), "no project path");
  assert.ok(!out.includes(w.env.ctx.paths.root), "no Owl path");
  assert.ok(!/\/(Users|home|tmp|private|var)\//.test(out), "no path at all");
}

test("not connected: the fixed sentence; after a cancelled or timed-out page, why it ended (J1, J3, J4, J5)", async () => {
  const w = await world({ connected: false });
  assert.equal(w.status(), NOT_CONNECTED_TOOL);
  assert.equal(NOT_CONNECTED_TOOL, "OnePeek Owl is installed but not connected to OnePeek. The person connects by typing /onepeek-owl:connect.");
  mkdirSync(join(w.env.ctx.paths.root, "connect"), { recursive: true });
  writeFileSync(join(join(w.env.ctx.paths.root, "connect"), "ended-note.json"), JSON.stringify({ why: "you cancelled in the browser" }));
  assert.equal(w.status(), `${NOT_CONNECTED_TOOL}\nThe last sign-in page ended: you cancelled in the browser.`);
  writeFileSync(join(join(w.env.ctx.paths.root, "connect"), "ended-note.json"), JSON.stringify({ why: "sign-in timed out" }));
  assert.equal(w.status(), `${NOT_CONNECTED_TOOL}\nThe last sign-in page ended: the sign-in page timed out.`);
  clean(w.status(), w);
});

test("connected, project not asked, not included, then included with no past job yet (J6, J11, J12)", async () => {
  const w = await world();
  const out = w.status();
  assert.equal(out, [CONNECTED, "This project: not asked yet; Owl asks in the next chat here.", NEXT_DAILY, sent(0, 0)].join("\n"));
  clean(out, w);
  include(w, false);
  assert.equal(w.status(), [CONNECTED, "This project: not included. To include it, the person types /onepeek-owl:projects.", NEXT_DAILY, sent(0, 0)].join("\n"));
  include(w, true);
  const label = w.status().split("\n")[1]!.replace(/^This project: included as (.+)\.$/, "$1");
  assert.ok(label.length > 0 && !label.includes("/"), label);
  const lines = w.status();
  assert.equal(lines, [CONNECTED, `This project: included as ${label}.`, "Past work: not started yet; Owl starts it at its next pass.", NEXT_HOURLY, NEXT_DAILY, sent(0, 0)].join("\n"));
  clean(lines, w);
});

test("past job by the helper's project-ref note: running, waiting to retry, done, gave up; date match stays the fallback (J11, J14)", async () => {
  const w = await world();
  include(w);
  const key = projectOf(w.dir)!.key;
  const pastLine = (): string => w.status().split("\n")[2]!;
  // fallback: the window ends on the day the project was included
  job(w, "a", { kind: "past", project_ref: "ref-mine", window: { from: "2026-10-21", to: DAY }, state: "running" });
  assert.equal(pastLine(), "Past work: running now.");
  // a second included project's job on the same day: the note decides
  job(w, "b", { kind: "past", project_ref: "ref-other", window: { from: "2026-10-21", to: DAY }, state: "gave_up", reason: "max_tries" });
  mkdirSync(projectRefsDir(w.env.ctx.paths.root), { recursive: true });
  writeFileSync(join(projectRefsDir(w.env.ctx.paths.root), key), JSON.stringify({ project_ref: "ref-other" }));
  assert.equal(pastLine(), "Past work: not done: Owl gave up (max_tries).");
  writeFileSync(join(projectRefsDir(w.env.ctx.paths.root), key), JSON.stringify({ project_ref: "ref-mine" }));
  assert.equal(pastLine(), "Past work: running now.");
  job(w, "a", { kind: "past", project_ref: "ref-mine", window: { from: "2026-10-21", to: DAY }, state: "due", next_try: "2026-11-20T11:30:00.000Z" });
  assert.equal(pastLine(), "Past work: waiting until 2026-11-20 11:30 UTC to try again.");
  job(w, "a", { kind: "past", project_ref: "ref-mine", window: { from: "2026-10-21", to: DAY }, state: "acked" });
  assert.equal(pastLine(), "Past work: done.");
  assert.equal(w.status().split("\n").at(-1), sent(0, 1));
  // a note naming a ref with no job: not started yet (the job is not made yet)
  writeFileSync(join(projectRefsDir(w.env.ctx.paths.root), key), JSON.stringify({ project_ref: "ref-none" }));
  assert.equal(pastLine(), "Past work: not started yet; Owl starts it at its next pass.");
  clean(w.status(), w);
});

test("no git email: the waiting line, without the word past and without the label's path (J13)", async () => {
  const w = await world();
  include(w);
  const key = projectOf(w.dir)!.key;
  mkdirSync(noEmailDir(w.env.ctx.paths.root), { recursive: true });
  writeFileSync(join(noEmailDir(w.env.ctx.paths.root), key), JSON.stringify({ since: "2026-11-20T10:00:00.000Z", label: "shop" }));
  const out = w.status().split("\n");
  assert.equal(out[2], "Owl is waiting: Claude could not tell which commits are yours here. Answer Owl's question about your git email in Claude Code."); // LLD 4e "Words"
  clean(out.join("\n"), w);
});

test("sent counts, waiting to send, next daily from the ledger (J15, J16)", async () => {
  const w = await world();
  include(w);
  job(w, "1", { kind: "hourly", project_ref: "r", window: { from: DAY, to: DAY }, state: "acked" });
  job(w, "2", { kind: "hourly", project_ref: "r", window: { from: DAY, to: DAY }, state: "acked" });
  job(w, "3", { kind: "daily", project_ref: "r", window: { from: "2026-11-19", to: "2026-11-19" }, state: "acked" });
  job(w, "4", { kind: "hourly", project_ref: "r", window: { from: DAY, to: DAY }, state: "queued" });
  job(w, "5", { kind: "daily", project_ref: "r", window: { from: DAY, to: DAY }, state: "due", next_try: "2026-11-21T00:05:00.000Z" });
  const out = w.status().split("\n");
  assert.equal(out.at(-2), "Next daily report: 2026-11-21 00:05 UTC, at the first chat after that.");
  assert.equal(out.at(-1), sent(2, 1, 1));
});

test("a written job held for review counts under review, not under waiting to send; Claude is told the box comes at a prompt", async () => {
  const w = await world();
  include(w);
  job(w, "6", { kind: "past", project_ref: "r", window: { from: "2026-11-13", to: DAY }, state: "written" });
  job(w, "7", { kind: "daily", project_ref: "r", window: { from: "2026-11-19", to: "2026-11-19" }, state: "written" });
  new WaitingStore(boxOf(w.env.ctx)).put({ job_id: "6".repeat(64), kind: "past", project_ref: "r", state: "waiting_review", kept: [], flagged: [{ topic: "highlight", text: "Led the schema change.", ask_user: true }], skills: [], made_at: new Date(w.env.clock.now).toISOString() });
  const out = w.status().split("\n");
  assert.ok(out.includes("Sent (last 7 days): 0 notes, 0 reports. Waiting to send: 1. Waiting for your review: 1."), out.join("\n"));
  assert.equal(out.at(-1), REVIEW_NEXT);
  const said: string[] = [];
  statusCommand(w.env.ctx, { line: (l) => void said.push(l) });
  assert.ok(said.some((l) => /past report for .*: waiting for your review\.$/.test(l)), said.join("\n"));
  assert.ok(said.some((l) => /daily report for .*: waiting to send\.$/.test(l)), said.join("\n"));
  assert.ok(!said.some((l) => l.includes("not written yet")), "a written job is never 'not written yet'");
});

test("/onepeek-owl:status: a sent project choice is no sent note or report; a failed call keeps its HTTP status and reason", async () => {
  const w = await world();
  include(w);
  await send(w.env.ctx); // the project choice goes
  const said: string[] = [];
  const c = w.env.ctx.controls();
  noteFailure(c, "rate_limited", w.env.clock.now - 1000, 429);
  w.env.ctx.saveControls(c);
  statusCommand(w.env.ctx, { line: (l) => void said.push(l) });
  const line = said.find((l) => l.startsWith("Notes and reports:")) ?? "";
  assert.match(line, /sent 0,/, line);
  assert.match(line, /Project choices sent: 1\./, line);
  assert.ok(said.some((l) => /  rate_limited \(HTTP 429\)$/.test(l)), said.join("\n"));
});

test("what stops Owl: one state sentence with its command, last (J17, J18b, J19)", async () => {
  const cases: [string, (w: World) => void, string][] = [
    ["paused everywhere", (w) => writeState(w.env.ctx.paths.stateFile, { ...readState(w.env.ctx.paths.stateFile), global: "paused" }), PAUSED_EVERYWHERE],
    ["off everywhere", (w) => writeState(w.env.ctx.paths.stateFile, { ...readState(w.env.ctx.paths.stateFile), global: "off" }), OFF_EVERYWHERE],
    ["paused here", (w) => writeState(w.env.ctx.paths.stateFile, { ...readState(w.env.ctx.paths.stateFile), projects: { [projectKey(w.dir)]: "paused" } }), PAUSED_HERE],
    ["off here", (w) => writeState(w.env.ctx.paths.stateFile, { ...readState(w.env.ctx.paths.stateFile), projects: { [projectKey(w.dir)]: "off" } }), OFF_HERE],
    ["revoked", (w) => setControls(w, { blocked: "revoked" }), REVOKED],
    ["needs reset", (w) => setControls(w, { blocked: "needs_reset" }), NEEDS_RESET],
    ["sends failing", (w) => setControls(w, { failures: 2, next_attempt_at: w.env.clock.now + 60_000, last_error: "network" }), "Not sending: sends failing: network. Owl tries again on its own."],
    ["insights off", (w) => writeBinding(w.env.ctx.paths, { ...boxOf(w.env.ctx).who, consent: false }), INSIGHTS_OFF],
  ];
  for (const [name, set, want] of cases) {
    const w = await world();
    include(w);
    set(w);
    const out = w.status();
    assert.equal(out.split("\n").at(-1), want, name);
    clean(out, w);
  }
  assert.equal(PAUSED_HERE, "Owl is paused in this project. To start it here, type /onepeek-owl:resume here.");
  assert.equal(OFF_HERE, "Owl is off in this project. To start it here, type /onepeek-owl:resume here.");
});

test("format refused, waiting (J18a): owl_status and /onepeek-owl:status give the D5 sentence while the 1 h wait holds", async () => {
  const w = await world();
  include(w);
  const c = w.env.ctx.controls();
  noteFailure(c, "schema_invalid", w.env.clock.now - 1000);
  c.next_attempt_at = w.env.clock.now + 3_600_000;
  w.env.ctx.saveControls(c);
  assert.equal(FORMAT_REFUSED, "OnePeek refused Owl's record format (schema_invalid). Owl tries again every hour. If this stays, update Owl or type /onepeek-owl:reset.");
  assert.equal(w.status().split("\n").at(-1), FORMAT_REFUSED);
  const said: string[] = [];
  statusCommand(w.env.ctx, { line: (l) => void said.push(l) });
  assert.equal(said.filter((l) => l === FORMAT_REFUSED).length, 1);
  assert.ok(!said.some((l) => l.startsWith("Not sending: sends failing")), "one sentence, not two");
  // the wait is over, or a later send worked: no format sentence
  w.env.clock.now += 3_600_001;
  assert.notEqual(w.status().split("\n").at(-1), FORMAT_REFUSED);
  w.env.clock.now -= 3_600_001;
  const ok = w.env.ctx.controls();
  ok.last_send_at = w.env.clock.now;
  w.env.ctx.saveControls(ok);
  assert.notEqual(w.status().split("\n").at(-1), FORMAT_REFUSED);
});

test("an unfinished disconnect wins over everything (D5)", async () => {
  const w = await world();
  writeFileSync(w.env.ctx.paths.removingFile, "");
  assert.equal(w.status(), UNFINISHED);
  assert.equal(UNFINISHED, "The last disconnect did not finish. Type /onepeek-owl:disconnect to finish it, or /onepeek-owl:connect to connect.");
});

test("no project folder: says so; never throws on damaged files", async () => {
  const w = await world();
  assert.equal(owlStatus({ paths: w.env.ctx.paths, projectDir: undefined, now: w.env.clock.now }).split("\n")[1], "This project: none (Claude Code is not in a project folder).");
  writeFileSync(w.env.ctx.paths.controlsFile, "{not json");
  writeFileSync(join(w.env.ctx.paths.root, "jobs"), "a file, not a folder");
  assert.doesNotThrow(() => w.status());
});

test("owl_status p95 over 200 calls is under 50 ms (Performance budget)", async () => {
  const w = await world();
  include(w);
  for (let i = 0; i < 20; i++) job(w, i.toString(16), { kind: "hourly", project_ref: "r", window: { from: DAY, to: DAY }, state: "acked" });
  const ms: number[] = [];
  for (let i = 0; i < 200; i++) {
    const t = performance.now();
    w.status();
    ms.push(performance.now() - t);
  }
  ms.sort((a, b) => a - b);
  const p95 = ms[Math.floor(ms.length * 0.95) - 1]!;
  const p50 = ms[Math.floor(ms.length * 0.5) - 1]!;
  console.log(`owl_status p50 ${p50.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms over 200 calls`);
  assert.ok(p95 < 50, `p95 ${p95} ms`);
});

function setControls(w: World, patch: Record<string, unknown>): void {
  const c = w.env.ctx.controls();
  Object.assign(c, patch);
  w.env.ctx.saveControls(c);
}
