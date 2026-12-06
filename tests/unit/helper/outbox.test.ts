// The helper's Outbox on the spool and sender: idempotent put by job id, filter inside, one send, deliveries read back
// from spool states. Invented data.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { SendOptions } from "../../../src/cli/engine.js";
import { send } from "../../../src/cli/engine.js";
import { deliveryOf, jobItemId, SpoolOutbox } from "../../../src/helper/outbox.js";
import { NO_V3_NAMES } from "../../../src/clean/v3.js";
import { setChoice } from "../../../src/project/choices.js";
import type { RecordV3, RecordV4 } from "../../../src/record/schema.js";
import type { Report } from "../../../src/jobs/states.js";
import { boxOf, includeShop, SHOP } from "../../helpers/draft.js";
import { makeEnv, type Env } from "../../helpers/env.js";

const REF = "c".repeat(64);
const win = { from: "2026-11-19T00:00:00Z", to: "2026-11-20T00:00:00Z" };
const job = (n: number) => ({ id: String(n).repeat(64), kind: "daily" as const, project_ref: REF, window: win });
const insights = (...texts: string[]): Report => ({ outcome: "insights", items: texts.map((text) => ({ topic: "highlight" as const, text, ask_user: false })), skills: ["TypeScript"] });

function rig(env: Env, refs = new Map([[REF, SHOP.path]])) {
  includeShop(env.ctx);
  const sends: SendOptions[] = [];
  const outbox = new SpoolOutbox({
    ctx: env.ctx,
    refs: () => refs,
    listFile: join(env.ctx.paths.root, "helper", "outbox.json"),
    names: async () => ({ ...NO_V3_NAMES, off: ["secretproject"] }),
    send: (ctx, opts) => (sends.push(opts), send(ctx, opts)),
  });
  return { outbox, sends };
}
const v4 = (env: Env): RecordV4[] => env.server.accepted.map((e) => e.record as RecordV4).filter((r) => r.schema === "worklog_record.v4");

test("outbox: put is idempotent by job id; drain sends once with the refs and reports acked", async () => {
  const env = await makeEnv();
  const { outbox, sends } = rig(env);
  await outbox.put(job(1), insights("Built a retry queue for uploads."));
  await outbox.put(job(1), { outcome: "empty" }); // a crash between put and the ledger move: put again
  assert.equal(env.ctx.spool.items().filter((i) => i.id === jobItemId(job(1).id)).length, 1);
  assert.ok(outbox.has(job(1).id) && !outbox.has(job(2).id));
  const r = await outbox.drain();
  assert.deepEqual(r, { deliveries: [{ job_id: job(1).id, kind: "acked" }] });
  assert.equal(sends.length, 1);
  assert.equal(sends[0]!.refs?.get(REF), SHOP.path);
  assert.deepEqual(v4(env).map((x) => [x.job_id, x.outcome, x.items?.length]), [[job(1).id, "insights", 1]]);
  assert.deepEqual(await outbox.drain(), { deliveries: [] }, "ended jobs leave the list");
});

test("outbox: the filter takes items out inside put; a withheld count goes with them; all taken out is empty", async () => {
  const env = await makeEnv();
  const { outbox } = rig(env);
  await outbox.put(job(1), insights("Built a retry queue for uploads.", "Shipped the secretproject launch page."));
  await outbox.put(job(2), insights("Fixed secretproject login."));
  await outbox.drain();
  const recs = v4(env);
  assert.deepEqual(recs.map((x) => [x.job_id, x.outcome, x.items?.length]), [[job(1).id, "insights", 1], [job(2).id, "empty", undefined]]);
  const withheld = env.server.accepted.map((e) => e.record as RecordV3).filter((x) => x.kind === "withheld");
  assert.deepEqual(withheld.map((x) => [x.source, x.count]), [["filter", 1], ["filter", 1]]);
  assert.ok(!env.server.allBodies.includes("secretproject"));
});

test("test_private_names: what the answer screen dropped before the report is counted in the withheld record", async () => {
  const env = await makeEnv();
  const { outbox } = rig(env);
  await outbox.put(job(1), { outcome: "insights", items: [{ topic: "highlight", text: "Built a retry queue for uploads.", ask_user: false }], skills: ["TypeScript"], held: 2 });
  await outbox.put(job(2), { outcome: "empty", held: 1 });
  await outbox.drain();
  assert.deepEqual(v4(env).map((x) => [x.job_id, x.outcome]), [[job(1).id, "insights"], [job(2).id, "empty"]]);
  const withheld = env.server.accepted.map((e) => e.record as RecordV3).filter((x) => x.kind === "withheld");
  assert.deepEqual(withheld.map((x) => [x.source, x.count]), [["filter", 2], ["filter", 1]]);
});

test("outbox: a project that is out is not recorded and the job ends dropped", async () => {
  const env = await makeEnv();
  const { outbox } = rig(env, new Map());
  await outbox.put(job(1), { outcome: "empty" });
  assert.ok(outbox.has(job(1).id));
  assert.deepEqual((await outbox.drain()).deliveries, [{ job_id: job(1).id, kind: "dropped" }]);
  assert.equal(v4(env).length, 0);
});

test("outbox: a project switched off after put is deleted unsent and reported dropped", async () => {
  const env = await makeEnv();
  const { outbox } = rig(env);
  await outbox.put(job(1), { outcome: "empty" });
  setChoice(boxOf(env.ctx), SHOP, false, env.clock.now);
  assert.deepEqual((await outbox.drain()).deliveries, [{ job_id: job(1).id, kind: "dropped" }]);
});

test("outbox: 409 job_already_recorded is acked; a 5xx leaves it later; a disconnect is a problem", async () => {
  const env = await makeEnv();
  const { outbox } = rig(env);
  await outbox.put(job(1), { outcome: "empty" });
  env.server.jobs.set(job(1).id, "f".repeat(64));
  assert.deepEqual((await outbox.drain()).deliveries, [{ job_id: job(1).id, kind: "acked" }]);
  await outbox.put(job(2), { outcome: "empty" });
  env.server.failNext = { status: 503 };
  assert.deepEqual((await outbox.drain()).deliveries, [{ job_id: job(2).id, kind: "later" }]);
  assert.ok(outbox.has(job(2).id));
  env.clock.now += 3_600_000;
  env.server.disconnected = true;
  const r = await outbox.drain();
  assert.equal(r.problem, "disconnected");
  // bytes a 5xx left signed may be held by the server: only their place and hashes stay, so the job is not ended here
  assert.deepEqual(r.deliveries, [{ job_id: job(2).id, kind: "later" }]);
  assert.equal(env.ctx.spool.items().find((i) => i.id === jobItemId(job(2).id))?.draft, undefined, "its content is gone");
});

test("outbox: deliveries from spool states (sent gap = refused with its code; stored = acked)", () => {
  const sig = (kind: string) => ({ record: { kind } }) as never;
  assert.deepEqual(deliveryOf("j", { id: "x", state: "sent", created: 0, held: true, reason: "content_held", signed: sig("held") }), { job_id: "j", kind: "refused", code: "content_held" });
  assert.deepEqual(deliveryOf("j", { id: "x", state: "sent", created: 0, signed: sig("expired") }), { job_id: "j", kind: "refused", code: "record_too_old" });
  assert.deepEqual(deliveryOf("j", { id: "x", state: "stored", created: 0 }), { job_id: "j", kind: "acked" });
  assert.deepEqual(deliveryOf("j", { id: "x", state: "signed", created: 0 }), { job_id: "j", kind: "later" });
  assert.deepEqual(deliveryOf("j", undefined), { job_id: "j", kind: "dropped" });
});
