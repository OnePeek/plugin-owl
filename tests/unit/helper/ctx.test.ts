// The helper wired on the real Owl data folder against the fake OnePeek server: one pass heartbeats with the keyed refs,
// makes the past job, runs it (fake runner), and sends its schema 4 report through the spool Outbox. Invented data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CtxLocal, openHelper, projectRefs } from "../../../src/helper/ctx.js";
import { renameChoice } from "../../../src/project/choices.js";
import type { RecordV4 } from "../../../src/record/schema.js";
import { boxOf, includeShop, SHOP } from "../../helpers/draft.js";
import { makeEnv } from "../../helpers/env.js";
import { answer, FakeRunner } from "../../helpers/owl-world.js";

const git = async (args: readonly string[]): Promise<string | undefined> => (args.includes("config") ? "me@example.test\n" : args.includes("log") ? "2026-11-18T10:00:00+00:00\x1fAdd search page\n 3 files changed\n" : undefined);

test("helper ctx: Local reads identity, key and included projects from the real folder", async () => {
  const env = await makeEnv();
  const local = new CtxLocal(env.ctx);
  includeShop(env.ctx);
  assert.equal(local.identity()?.install_id, env.server.installId);
  assert.equal(local.projectKey(), env.server.projectKey);
  assert.deepEqual(local.projects().map((p) => p.root), [SHOP.path]);
  const refs = await projectRefs(local, git);
  assert.deepEqual([...refs.values()], [SHOP.path], "the engine's map: keyed ref to the choice's path");
  local.saveProjectKey("bad");
  assert.equal(local.projectKey(), env.server.projectKey);
});

test("helper ctx: one pass heartbeats with refs and the label, makes and sends the past report as schema 4", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  assert.ok(renameChoice(boxOf(env.ctx), SHOP.key, "Shop", Date.parse("2026-11-20T09:00:00Z")));
  const runner = new FakeRunner();
  runner.ends.push({ kind: "answer", stdout: answer([{ topic: "highlight", text: "Built a search page for products.", ask_user: false }]) });
  const helper = openHelper(env.ctx, { git, run: { runner: runner.fn, claude: () => "/usr/local/bin/claude", env: { PATH: "/bin" }, template: "{{PERIOD}}\n{{COMMITS}}\n{{REPORTED}}", reported: () => [] } });
  assert.equal(await helper.pass({ sessionStart: true }), "done");
  const hb = env.server.heartbeats[0] as { projects?: { project_ref: string; label?: string }[] };
  assert.equal(hb.projects?.length, 1);
  assert.equal(hb.projects![0]!.label, "Shop");
  assert.ok(!JSON.stringify(env.server.heartbeats).includes(SHOP.path), "no path leaves the device");
  const v4 = env.server.accepted.map((e) => e.record as RecordV4).filter((r) => r.schema === "worklog_record.v4" && r.kind === "past");
  assert.equal(v4.length, 1);
  assert.equal(v4[0]!.project_ref, hb.projects![0]!.project_ref);
  assert.ok(!env.server.seen.filter((x) => x.path.endsWith("/records")).some((x) => x.body.includes("Shop")), "the label never rides in a record");
});

test("helper ctx: a heartbeat answered 403 install_disconnected ends the pass disconnected", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  env.server.disconnected = true;
  const helper = openHelper(env.ctx, { git, run: { runner: new FakeRunner().fn, claude: () => undefined, env: {}, template: "", reported: () => [] } });
  assert.equal(await helper.pass({ sessionStart: true }), "disconnected");
  assert.equal(env.ctx.controls().blocked, "disconnected");
});
