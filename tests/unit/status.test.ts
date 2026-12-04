// The device status report (T107, decisions 202 and 624): the state the device works out from its own files, the order in
// which states win, the failure history that a success does not wipe, and how often the report goes. Throwaway folders only.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sessionDir } from "../../src/ask/session.js";
import { backoff, reportStatus, send } from "../../src/cli/engine.js";
import { askDir, Box, readState, writeBinding } from "../../src/state/store.js";
import { failing, HISTORY_MAX, noteFailure } from "../../src/status/history.js";
import { computeStatus, REPORT_EVERY_MS } from "../../src/status/report.js";
import { boxOf } from "../helpers/draft.js";
import { makeEnv, type Env } from "../helpers/env.js";
import { writeState } from "../helpers/state.js";

const MIN = 60_000;
const status = (e: Env) => computeStatus(e.ctx.paths, e.ctx.controls(), e.clock.now);
const setControls = (e: Env, f: (c: ReturnType<Env["ctx"]["controls"]>) => void): void => {
  const c = e.ctx.controls();
  f(c);
  e.ctx.saveControls(c);
};
/** A review box is offered in an open chat and not answered yet. */
const reviewOpen = (e: Env): void => {
  const box = boxOf(e.ctx);
  box.write("items/open", { id: "b1", chat: sessionDir(box, "chat-1"), items: ["i1"], hashes: ["h1"], at: e.clock.now });
};

test("status precedence: sends_failing > plugin_outdated > insights_off > waiting_review > paused > off_some_projects > active", async () => {
  const e = await makeEnv();
  const steps: [string, (e: Env) => void, object][] = [
    ["nothing", () => undefined, { state: "active" }],
    ["a project off", (x) => writeState(x.ctx.paths.stateFile, { ...readState(x.ctx.paths.stateFile), projects: { abcd1234: "off" } }), { state: "off_some_projects" }],
    ["paused", (x) => writeState(x.ctx.paths.stateFile, { ...readState(x.ctx.paths.stateFile), global: "paused" }), { state: "paused" }],
    ["a review box", reviewOpen, { state: "waiting_review" }],
    ["insights consent off", (x) => writeBinding(x.ctx.paths, { ...boxOf(x.ctx).who, consent: false }), { state: "not_sending", reason: "insights_off" }],
    ["build retired", (x) => setControls(x, (c) => void (c.build_status = "retired")), { state: "not_sending", reason: "plugin_outdated" }],
    ["sends fail", (x) => setControls(x, (c) => noteFailure(c, "daily_cap", x.clock.now)), { state: "not_sending", reason: "sends_failing", last_error: "daily_cap" }],
  ];
  for (const [name, step, want] of steps) {
    step(e);
    assert.deepEqual(status(e), want, name);
  }
  // each state wins only over the ones after it: undo from the top
  setControls(e, (c) => void (c.last_send_at = e.clock.now + 1));
  assert.deepEqual(status(e), { state: "not_sending", reason: "plugin_outdated" });
  setControls(e, (c) => void (c.build_status = "current"));
  assert.deepEqual(status(e), { state: "not_sending", reason: "insights_off" });
});

test("a paused web state and the off flag count as paused; a server code Owl does not know is sent as unavailable", async () => {
  const e = await makeEnv();
  setControls(e, (c) => void (c.server_state = "paused"));
  assert.deepEqual(status(e), { state: "paused" });
  setControls(e, (c) => void (c.server_state = "active"));
  writeFileSync(join(e.ctx.paths.root, "off"), "");
  assert.deepEqual(status(e), { state: "paused" });
  setControls(e, (c) => noteFailure(c, "network", e.clock.now));
  assert.deepEqual(status(e), { state: "not_sending", reason: "sends_failing", last_error: "unavailable" });
});

test("the failure history is kept after a success; the success only ends the sends_failing state", async () => {
  const e = await makeEnv();
  await e.add("a");
  e.server.failNext = { status: 503, reason: "unavailable" };
  await send(e.ctx);
  assert.deepEqual(status(e), { state: "not_sending", reason: "sends_failing", last_error: "unavailable" });
  e.clock.now += 20 * MIN;
  await send(e.ctx);
  assert.equal(e.server.accepted.length > 0, true, "the retry was sent");
  const c = e.ctx.controls();
  assert.deepEqual(c.history?.map((f) => f.code), ["unavailable"], "codes and times only, and still there");
  assert.equal(failing(c), undefined);
  assert.deepEqual(status(e), { state: "active" });
  // the history is bounded: the last 20
  setControls(e, (x) => {
    for (let i = 0; i < HISTORY_MAX + 5; i++) noteFailure(x, `http_${500 + i}`, e.clock.now + i);
  });
  const h = e.ctx.controls().history!;
  assert.deepEqual([h.length, h[0]!.code, h.at(-1)!.code], [HISTORY_MAX, "http_505", "http_524"]);
});

test("a store that cannot be opened gives sends_failing, never silence; a store that opens again ends it", async () => {
  const e = await makeEnv();
  const keyFile = join(askDir(e.ctx.paths.root), "key");
  const key = readFileSync(keyFile);
  writeFileSync(keyFile, "short");
  assert.equal(Box.open(e.ctx.paths), undefined);
  await send(e.ctx);
  assert.deepEqual(status(e), { state: "not_sending", reason: "sends_failing", last_error: "unavailable" });
  assert.equal(e.ctx.controls().history?.at(-1)?.code, "store_unreadable");
  assert.equal(await reportStatus(e.ctx), true);
  assert.deepEqual(e.server.statusReports, [{ state: "not_sending", reason: "sends_failing", last_error: "unavailable" }]);
  writeFileSync(keyFile, key);
  e.clock.now += MIN;
  await send(e.ctx);
  assert.deepEqual(status(e), { state: "active" });
});

test("the report goes on a change at once and otherwise at most every 15 minutes; a 429 waits for Retry-After", async () => {
  const e = await makeEnv();
  const sent = (): unknown[] => e.server.statusReports;
  assert.equal(await reportStatus(e.ctx), true);
  assert.deepEqual(sent(), [{ state: "active" }], "state only: no reason, no project, no text");
  assert.equal(await reportStatus(e.ctx), false);
  e.clock.now += REPORT_EVERY_MS - 1;
  assert.equal(await reportStatus(e.ctx), false, "same state within 15 minutes: nothing");
  e.clock.now += 1;
  assert.equal(await reportStatus(e.ctx), true, "15 minutes: the same state again");
  writeState(e.ctx.paths.stateFile, { ...readState(e.ctx.paths.stateFile), global: "paused" });
  assert.equal(await reportStatus(e.ctx), true, "a change goes at once");
  assert.deepEqual(sent().slice(-1), [{ state: "paused" }]);

  e.server.statusFail = { status: 429, reason: "rate_limited", retryAfter: 300 };
  writeState(e.ctx.paths.stateFile, { ...readState(e.ctx.paths.stateFile), global: "on" });
  const before = e.server.seen.length;
  assert.equal(await reportStatus(e.ctx), false);
  assert.equal(e.server.seen.length > before, true, "it was tried");
  e.server.statusFail = undefined;
  const tried = e.server.seen.length;
  e.clock.now += 5 * MIN - 1;
  assert.equal(await reportStatus(e.ctx), false);
  assert.equal(e.server.seen.length, tried, "nothing is tried before Retry-After");
  e.clock.now += 1;
  assert.equal(await reportStatus(e.ctx), true);
  assert.deepEqual(sent().slice(-1), [{ state: "active" }]);

  // a refusal without Retry-After still waits a minute
  e.server.statusFail = { status: 503 };
  setControls(e, (c) => void (c.server_state = "paused"));
  assert.equal(await reportStatus(e.ctx), false);
  e.server.statusFail = undefined;
  e.clock.now += MIN - 1;
  assert.equal(await reportStatus(e.ctx), false);
  e.clock.now += 1;
  assert.equal(await reportStatus(e.ctx), true);
});

test("a signed-out or disconnected device reports nothing", async () => {
  const e = await makeEnv();
  writeFileSync(e.ctx.paths.disconnectedFile, "1");
  assert.equal(await reportStatus(e.ctx), false);
  assert.deepEqual(e.server.statusReports, []);
});

test("a device the server ended (403 install_disconnected) counts as stopped: no report goes", async () => {
  const e = await makeEnv();
  setControls(e, (c) => void (c.blocked = "disconnected"));
  assert.equal(await reportStatus(e.ctx), false);
  assert.deepEqual(e.server.statusReports, []);
});

test("sends are tried again after 1, 2, 4, 8, then every 15 minutes", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 9].map(backoff), [1, 2, 4, 8, 15, 15, 15].map((m) => m * MIN));
});
