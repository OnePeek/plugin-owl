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

const HOUR = 3_600_000;
const posts = (env: Env): number => env.server.seen.filter((s) => s.path.endsWith("/records")).length;
/** Every POST /records is answered with this refusal. */
function refuseAll(env: Env, f: NonNullable<Env["server"]["failNext"]>): void {
  const real = env.server.fetch;
  env.ctx.fetchImpl = async (u, i) => {
    if (u.endsWith("/records")) env.server.failNext = { ...f };
    return real(u, i);
  };
}

test("engine v4 (LLD 4d): a gap entry refused as schema_invalid waits 1 h and tries again; it never needs a reset", async () => {
  const env = await makeEnv();
  await env.add("s1");
  refuseAll(env, { status: 422, reason: "schema_invalid", index: 0 }); // the record, then its gap entry
  await send(env.ctx);
  const n = posts(env);
  assert.ok(n <= 2, `one record try, one gap try: ${n}`);
  assert.equal(env.ctx.controls().blocked, undefined, "not needs_reset");
  assert.equal((env.ctx.controls().next_attempt_at ?? 0) - env.clock.now, HOUR);
  await send(env.ctx);
  assert.equal(posts(env), n, "silent for the hour");
  env.clock.now += HOUR + 1;
  await send(env.ctx);
  assert.ok(posts(env) > n, "tries again after the hour");
});

test("engine v4: a gap entry refused for another reason, and a chain 409 one resync cannot mend, still need a reset", async () => {
  const other = await makeEnv();
  await other.add("s1");
  refuseAll(other, { status: 422, reason: "bad_signature", index: 0 });
  await send(other.ctx);
  assert.equal(other.ctx.controls().blocked, "needs_reset");

  const env = await makeEnv();
  await env.add("s1");
  env.clock.now += 11 * 60_000;
  assert.equal(await send(env.ctx), "sent"); // seq 1 has its receipt
  await env.add("s2");
  env.clock.now += 11 * 60_000;
  refuseAll(env, { status: 409, reason: "seq_conflict", expected_seq: 2 }); // the server wants 2, refuses the 2 it gets: lost
  const before = posts(env);
  await send(env.ctx);
  assert.ok(posts(env) - before <= 2, "at most one resync, then it stops: it never loops");
  assert.equal(env.ctx.controls().blocked, "needs_reset");
});
