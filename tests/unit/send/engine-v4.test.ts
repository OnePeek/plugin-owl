// Schema 4 in the sender: job drafts are judged by their keyed project ref, 409 job_already_recorded counts as acked,
// a disconnected install deletes its unsent work. Invented data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { send, type ProjectRefs } from "../../../src/cli/engine.js";
import { setChoice, yesOf } from "../../../src/project/choices.js";
import { jobContent } from "../../../src/record/build.js";
import type { RecordV4 } from "../../../src/record/schema.js";
import { boxOf, includeShop, SHOP } from "../../helpers/draft.js";
import { makeEnv, type Env } from "../../helpers/env.js";

const REF = "c".repeat(64);
const refs: ProjectRefs = new Map([[REF, SHOP.path]]);
const win = { from: "2026-11-19T00:00:00Z", to: "2026-11-20T00:00:00Z" };

function putJob(env: Env, n: number, report: Parameters<typeof jobContent>[1] = { outcome: "empty" }): string {
  const c = includeShop(env.ctx);
  const who = boxOf(env.ctx).who;
  const job = { id: String(n).repeat(64).slice(0, 64), kind: "daily" as const, project_ref: REF, window: win };
  const id = `job:${job.id}`;
  env.ctx.spool.append({ t: "pending", id, at: env.clock.now + n, install_id: who.installId, draft: { created_at_device: new Date(env.clock.now).toISOString(), account_id: who.accountId, content: jobContent(job, report, who.consentVersion), yes: yesOf(c), project_id: c.ref } });
  return id;
}
const state = (env: Env, id: string): string | undefined => env.ctx.spool.items().find((i) => i.id === id)?.state;
const v4 = (env: Env): RecordV4[] => env.server.accepted.map((e) => e.record as RecordV4).filter((r) => r.schema === "worklog_record.v4");

test("engine v4: a job draft goes with the helper's refs as a schema 4 report", async () => {
  const env = await makeEnv();
  const id = putJob(env, 1, { outcome: "insights", items: [{ topic: "highlight", text: "Built a retry queue for uploads.", ask_user: false }], skills: [] });
  assert.equal(await send(env.ctx, { refs }), "sent");
  assert.equal(state(env, id), "sent");
  assert.deepEqual(v4(env).map((r) => [r.kind, r.outcome, r.project_ref]), [["daily", "insights", REF]]);
});

test("engine v4: without refs a job draft waits; with refs that lack its ref it is deleted", async () => {
  const env = await makeEnv();
  const id = putJob(env, 1);
  await send(env.ctx);
  assert.equal(state(env, id), "pending", "held, not deleted");
  assert.equal(v4(env).length, 0);
  await send(env.ctx, { refs: new Map() });
  assert.equal(state(env, id), undefined, "deleted: no included project has this ref");
  assert.equal(v4(env).length, 0);
});

test("engine v4: a project switched off, or a new Yes, deletes its job drafts", async () => {
  const env = await makeEnv();
  const id = putJob(env, 1);
  setChoice(boxOf(env.ctx), SHOP, false, env.clock.now);
  await send(env.ctx, { refs });
  assert.equal(state(env, id), undefined);
  assert.equal(v4(env).length, 0);
});

test("engine v4: 409 job_already_recorded drops that draft as acked and signs the next at the same seq", async () => {
  const env = await makeEnv();
  const dup = putJob(env, 1);
  const next = putJob(env, 2);
  env.server.jobs.set("1".repeat(64), "f".repeat(64)); // another report of job 1 is stored (another laptop)
  await send(env.ctx, { refs });
  const d = env.ctx.spool.items().find((i) => i.id === dup)!;
  assert.deepEqual([d.state, d.reason, d.signed], ["dropped", "job_already_recorded", undefined]);
  assert.equal(state(env, next), "sent");
  const r = v4(env);
  assert.deepEqual(r.map((x) => x.job_id), ["2".repeat(64)]);
  const before = env.server.accepted.filter((e) => e.record.seq < r[0]!.seq).length;
  assert.equal(r[0]!.seq, before + 1, "the duplicate took no seq");
});

test("engine v4: 403 install_disconnected stops sending and deletes unsent work", async () => {
  const env = await makeEnv();
  const id = putJob(env, 1);
  env.server.disconnected = true;
  assert.equal(await send(env.ctx, { refs }), "stopped");
  assert.equal(env.ctx.controls().blocked, "disconnected");
  assert.equal(state(env, id), undefined);
});
