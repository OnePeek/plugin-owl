// LLD 4d "Past work right after the project Yes" (founder item 7). The 12-04 trace: a session started (heartbeat sent, no
// project yet), the person picked Yes at 13:58Z, the drain sent the project_choice and the device reported due_jobs 0 until
// the next session. Now the pass that stores the Yes heartbeats again and makes and runs the past job at once. Invented data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { drainWithHelper } from "../../../src/cli/drain.js";
import type { HelperWiring } from "../../../src/helper/ctx.js";
import type { RecordV4 } from "../../../src/record/schema.js";
import { setChoice } from "../../../src/project/choices.js";
import { boxOf, SHOP } from "../../helpers/draft.js";
import { makeEnv } from "../../helpers/env.js";
import { answer, FakeRunner } from "../../helpers/owl-world.js";

const git = async (args: readonly string[]): Promise<string | undefined> => (args.includes("config") ? "me@example.test\n" : args.includes("log") ? "2026-11-18T10:00:00+00:00\x1fAdd search page\n 3 files changed\n" : undefined);
const wiringWith = (runner: FakeRunner): HelperWiring => ({ git, run: { runner: runner.fn, claude: () => "/usr/local/bin/claude", env: { PATH: "/bin" }, template: "{{PERIOD}}\n{{COMMITS}}\n{{REPORTED}}", reported: () => [], exists: () => true } });
const noSleep = async (): Promise<void> => undefined;
const kinds = (accepted: { record: unknown }[]): string[] => accepted.map((e) => (e.record as RecordV4).kind);

test("item 7 (12-04 trace): the pass that stores the project Yes heartbeats again and runs the past job at once", async () => {
  const env = await makeEnv();
  const runner = new FakeRunner();
  runner.ends.push({ kind: "answer", stdout: answer([{ topic: "highlight", text: "Built a search page for products.", ask_user: false }]) });
  await drainWithHelper(env.ctx, { helper: true, sessionStart: true }, () => wiringWith(runner), noSleep); // session start: no project yet
  const first = env.server.heartbeats.length;
  const runs = runner.calls.length;
  assert.ok(first >= 1, "the session-start heartbeat went");
  env.clock.now += 5 * 60_000; // Yes a few minutes later: the 15-minute heartbeat is not due
  setChoice(boxOf(env.ctx), SHOP, true, env.clock.now); // the box's Yes, not yet sent
  await drainWithHelper(env.ctx, { helper: true, sessionStart: false }, () => wiringWith(runner), noSleep);
  assert.ok(kinds(env.server.accepted).includes("project_choice"), "the Yes was stored");
  assert.equal(env.server.heartbeats.length, first + 1, "one more heartbeat, right after the Yes");
  assert.equal(runner.calls.length, 1, "one past run, started in the same drain as the Yes");
  assert.ok(kinds(env.server.accepted).includes("past"), `the past report went: ${kinds(env.server.accepted).join(", ")}`);
  const order = kinds(env.server.accepted);
  assert.ok(order.indexOf("project_choice") < order.indexOf("past"), "the choice is on the server before the past report");
});

test("item 7: a drain that stores no new Yes sends no extra heartbeat", async () => {
  const env = await makeEnv();
  const runner = new FakeRunner();
  await drainWithHelper(env.ctx, { helper: true, sessionStart: true }, () => wiringWith(runner), noSleep);
  const first = env.server.heartbeats.length;
  const runs = runner.calls.length;
  env.clock.now += 5 * 60_000;
  setChoice(boxOf(env.ctx), SHOP, false, env.clock.now); // a No is stored, not a Yes
  await drainWithHelper(env.ctx, { helper: true, sessionStart: false }, () => wiringWith(runner), noSleep);
  assert.equal(env.server.heartbeats.length, first, "no heartbeat for a No");
  await drainWithHelper(env.ctx, { helper: true, sessionStart: false }, () => wiringWith(runner), noSleep);
  assert.equal(env.server.heartbeats.length, first, "nothing new stored: none either");
  assert.equal(runner.calls.length, runs, "no run");
});
