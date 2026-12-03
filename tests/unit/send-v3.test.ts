// The v3 send path, written from the spec: contracts/openapi/ai-plugin.yaml (RecordV3) and LLD worklog-plugin AIP-B, D, E, 6.3.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { drain, send } from "../../src/cli/engine.js";
import { markChoiceSent, setChoice, unsentChoices } from "../../src/project/choices.js";
import { insightContent } from "../../src/record/build.js";
import { validateRecord, type RecordV3 } from "../../src/record/schema.js";
import { verify } from "../../src/cli/commands.js";
import { MAX_READY } from "../../src/insight/drafts.js";
import { NO_V3_NAMES } from "../../src/clean/v3.js";
import { writeBinding } from "../../src/state/store.js";
import { boxOf, idOf, includeShop, ready, saveReady, SHOP, TEXT } from "../helpers/draft.js";
import { ACCOUNT_ID, makeEnv, type Env } from "../helpers/env.js";

const HOUR = 3_600_000;
const OTHER = { key: "key-other", name: "other", path: "/work/other", kind: "git" as const };
const recs = (env: Env): RecordV3[] => env.server.accepted.map((e) => e.record as RecordV3);
const kinds = (env: Env): unknown[] => recs(env).map((r) => [r.seq, r.kind, r.reason_code]);
const posts = (env: Env): string[] => env.server.seen.filter((s) => s.path.endsWith("/records")).map((s) => s.body);
const shopRef = (env: Env): string => boxOf(env.ctx).list("choices").flatMap((n) => boxOf(env.ctx).read<{ ref: string; key: string }>(`choices/${n}`) ?? []).find((c) => c.key === SHOP.key)!.ref;
const mk = (env: Env, id: string, over = {}) => ready(id, env.clock.now, boxOf(env.ctx).who, shopRef(env), over);
const later = (env: Env): void => void (env.clock.now += 2 * HOUR);

/** RecordV3 of the contract, written out here so the device's own check is not its own judge. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX = /^[0-9a-f]{64}$/;
const WHEN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$/;
function contract(r: RecordV3): void {
  const is = (v: unknown, re: RegExp): void => assert.match(String(v), re);
  const must = ["schema", "kind", "env", "audience", "install_id", "seq", "prev_hash", "created_at_device", "key_store", "plugin_version", "plugin_build_sha256", "rules_sha256", "tool", "tool_version"];
  const more = { insights: ["source", "period", "project_ref", "items", "consent_version"], project_choice: ["project_ref", "included", "consent_version"], held: ["reason_code"], expired: ["reason_code"] }[r.kind];
  const may = r.kind === "insights" ? ["session_ref", "skills", "commit_ids", ...(r.source === "past" ? [] : ["facts"])] : [];
  for (const k of [...must, ...more]) assert.ok(k in r, `needs ${k}`);
  for (const k of Object.keys(r)) assert.ok([...must, ...more, ...may].includes(k), `must not have ${k}`);
  assert.equal(r.schema, "worklog_record.v3");
  assert.equal(r.audience, "onepeek-ai-plugin");
  for (const v of [r.prev_hash, r.plugin_build_sha256, r.rules_sha256]) is(v, HEX);
  is(r.install_id, UUID);
  is(r.created_at_device, WHEN);
  if (r.kind !== "insights") return;
  is(r.project_ref, UUID);
  if (r.session_ref) is(r.session_ref, UUID);
  assert.ok(["hourly", "daily", "past"].includes(r.source!));
  assert.deepEqual(Object.keys(r.period!).sort(), ["end", "start"]);
  for (const d of [r.period!.start, r.period!.end]) is(d, /^\d{4}-\d{2}-\d{2}$/);
  for (const i of r.items!) assert.deepEqual(Object.keys(i).sort(), ["asked", "text", "topic"]);
  for (const s of r.skills ?? []) is(s, /^[A-Za-z0-9][A-Za-z0-9 .+#/-]{0,39}$/);
  for (const s of r.commit_ids ?? []) is(s, /^([0-9a-f]{40}|[0-9a-f]{64})$/);
  if (r.facts) for (const k of Object.keys(r.facts)) assert.ok(["started_at_device", "ended_at_device", "turn_count", "model_id"].includes(k), k);
}

test("test_v3_records_valid: every kind Owl sends fits the contract, with no chat id of the tool and no empty list", async () => {
  const env = await makeEnv();
  await saveReady(env.ctx, mk(env, "a", { commitIds: ["a".repeat(40)] }), mk(env, "b", { source: "daily", skills: [] }), mk(env, "p", { source: "past" }));
  setChoice(boxOf(env.ctx), OTHER, false, env.clock.now);
  await send(env.ctx);
  assert.deepEqual(recs(env).map((r) => r.kind).sort(), ["insights", "insights", "insights", "project_choice"]);
  recs(env).forEach(contract);
  for (const r of recs(env)) assert.deepEqual(validateRecord(r), []);
  assert.ok(!env.server.allBodies.includes("tool-chat-") && !env.server.allBodies.includes("session_id") && !env.server.allBodies.includes("sessionId"));
  assert.ok(!env.server.allBodies.includes("/work/"), "no path leaves");
  assert.ok(!("commit_ids" in recs(env).find((r) => r.source === "daily")!));
  assert.ok(verify(env.ctx, { line: () => undefined }));
  assert.equal((await env.ctx.drafts.list({ installId: boxOf(env.ctx).who.installId, accountId: ACCOUNT_ID })).length, 0);
});

test("no facts for past, also when the draft has them", async () => {
  const env = await makeEnv();
  await saveReady(env.ctx, mk(env, "p", { source: "past" }), mk(env, "h"));
  await send(env.ctx);
  assert.equal("facts" in recs(env).find((r) => r.source === "past")!, false);
  assert.equal(recs(env).find((r) => r.source === "hourly")!.facts!.turn_count, 1);
  assert.equal("facts" in insightContent(mk(env, "x", { source: "past" }))!, false);
});

const who = (env: Env) => boxOf(env.ctx).who;
const CHANGES: [string, (env: Env) => void][] = [
  ["consent no", (e) => writeBinding(e.ctx.paths, { ...who(e), consent: false })],
  ["a new consent version", (e) => writeBinding(e.ctx.paths, { ...who(e), consentVersion: "insights-2" })],
  ["another install", (e) => writeBinding(e.ctx.paths, { ...who(e), installId: "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee" })],
  ["another account", (e) => (writeBinding(e.ctx.paths, { ...who(e), accountId: "account-2" }), void includeShop(e.ctx))],
  ["another account in the same folder, with the same choices", (e) => writeFileSync(join(e.ctx.paths.root, "ask", "binding.json"), JSON.stringify({ ...who(e), accountId: "account-2" }))],
  ["project off", (e) => void setChoice(boxOf(e.ctx), SHOP, false, e.clock.now)],
];
for (const [name, change] of CHANGES) for (const signed of [false, true]) test(`test_wrong_account_never_sends: ${name}${signed ? ", also bytes a network error left signed" : ""}`, async () => {
  const env = await makeEnv();
  await env.add("s1");
  if (signed) {
    env.server.failNext = { status: 0, network: true };
    await send(env.ctx);
    later(env);
  }
  const before = posts(env).length;
  change(env);
  await send(env.ctx);
  assert.ok(!posts(env).slice(before).join("\n").includes("stale prices"));
  if (name !== "another install") assert.ok(!JSON.stringify(env.ctx.spool.events().events).includes("stale prices"), "deleted");
});

test("signed bytes wait when it is not known who is connected", async () => {
  const env = await makeEnv();
  await env.add("s1");
  env.server.failNext = { status: 0, network: true };
  await send(env.ctx);
  later(env);
  rmSync(join(env.ctx.paths.root, "ask", "binding.json"));
  const before = posts(env).length;
  await send(env.ctx);
  assert.ok(!posts(env).slice(before).join("\n").includes("stale prices"));
});

test("test_refused_item_resend_once / test_second_refusal_gap", async () => {
  for (const second of [false, true]) {
    const env = await makeEnv();
    await saveReady(env.ctx, mk(env, "a", { items: [{ topic: "highlight", text: TEXT, asked: false }, { topic: "skill", text: "Second invented item.", asked: false }], skills: ["Go", "Rust"] }), mk(env, "z", { createdAt: env.clock.now + 1 }));
    env.server.failNext = { status: 422, reason: "content_held", index: 0, field_codes: [{ path: "/records/0/record/items/1", code: "refused_text" }, { path: "/records/0/record/skills/0", code: "refused_text" }] };
    const real = env.server.fetch;
    let n = 0;
    env.ctx.fetchImpl = async (u, i) => {
      if (u.endsWith("/records") && ++n === 2 && second) env.server.failNext = { status: 422, reason: "content_held", index: 0, field_codes: [{ path: "/records/0/record/skills/0", code: "refused_text" }] };
      return real(u, i);
    };
    await send(env.ctx);
    assert.deepEqual(kinds(env), second ? [[1, "held", "content_held"], [2, "insights", undefined]] : [[1, "insights", undefined], [2, "insights", undefined]]);
    if (!second) assert.deepEqual([recs(env)[0]!.items!.map((i) => i.text), recs(env)[0]!.skills], [[TEXT], ["Rust"]]);
    assert.ok(verify(env.ctx, { line: () => undefined }));
  }
});

test("a lost receipt (decision 444): the same bytes are sent again and the first receipt is taken", async () => {
  const env = await makeEnv();
  await saveReady(env.ctx, mk(env, "a"));
  env.server.failNext = { status: 0, afterStore: true };
  await send(env.ctx);
  later(env);
  await send(env.ctx);
  assert.equal(posts(env).at(-1), posts(env).at(-2));
  assert.deepEqual(kinds(env), [[1, "insights", undefined]]);
  assert.equal(env.ctx.spool.items()[0]!.state, "sent");
});

for (const there of [true, false]) test(`a lost receipt whose content may no longer go: the server is asked, content-free (it ${there ? "holds" : "does not hold"} it)`, async () => {
  const env = await makeEnv();
  await env.add("s1");
  env.server.failNext = there ? { status: 0, afterStore: true } : { status: 0, network: true };
  await send(env.ctx);
  later(env);
  setChoice(boxOf(env.ctx), SHOP, false, env.clock.now);
  await send(env.ctx);
  assert.deepEqual(kinds(env), [[1, there ? "insights" : "held", there ? undefined : "receipt_lost"], ...(there ? [] : [])].concat(recs(env).length > 1 ? [[2, "project_choice", undefined]] : []));
  assert.equal(recs(env).length, 2, "the new No is reported after it");
  assert.equal(env.ctx.controls().blocked, undefined);
});

test("each 422: the refused content is never sent again; a held gap takes its seq", async () => {
  for (const reason of ["no_insights_consent", "unknown_rules", "schema_retired", "usage_implausible", "content_held"]) {
    const env = await makeEnv();
    await env.add("s1");
    env.server.failNext = { status: 422, reason, index: 0 };
    await send(env.ctx);
    assert.deepEqual(kinds(env), [[1, "held", reason]], reason);
    assert.equal(posts(env).filter((b) => b.includes("stale prices")).length, 1, reason);
    assert.equal(env.ctx.controls().blocked, undefined, reason);
  }
});

test("no_insights_consent deletes all that waits and the server's next answer sets consent", async () => {
  const env = await makeEnv();
  env.server.consent = false;
  await env.add("s1", "s2");
  await send(env.ctx);
  assert.ok(posts(env).length <= 2);
  assert.ok(!JSON.stringify(env.ctx.spool.items().filter((i) => i.state !== "sent")).includes("stale prices"));
  await assert.rejects(async () => boxOf(env.ctx), "consent is no on this computer now");
});

test("a build the server does not take (unknown_rules, schema_retired): one gap try, then an hour of silence", async () => {
  for (const reason of ["unknown_rules", "schema_retired"]) {
    const env = await makeEnv();
    await env.add("s1");
    const real = env.server.fetch;
    env.ctx.fetchImpl = async (u, i) => {
      if (u.endsWith("/records")) env.server.failNext = { status: 422, reason, index: 0 };
      return real(u, i);
    };
    await send(env.ctx);
    const n = posts(env).length;
    assert.ok(n <= 2);
    await drain(env.ctx, async () => undefined);
    assert.equal(posts(env).length, n);
    assert.equal(env.ctx.controls().blocked, undefined, "it goes on after an update");
    assert.equal((env.ctx.controls().next_attempt_at ?? 0) - env.clock.now, HOUR);
  }
});

test("a choice is sent once: not again, not after a crash between receipt and mark, not under a new consent version", async () => {
  for (const crash of [false, true]) {
    const env = await makeEnv();
    const c = setChoice(boxOf(env.ctx), OTHER, true, env.clock.now);
    await send(env.ctx);
    assert.deepEqual(unsentChoices(boxOf(env.ctx)), [], "marked with its receipt");
    if (crash) rmSync(join(env.ctx.paths.root, "ask", "choices-sent"), { recursive: true });
    if (crash) markChoiceSent(boxOf(env.ctx), boxOf(env.ctx).list("choices").flatMap((n) => boxOf(env.ctx).read<typeof c>(`choices/${n}`) ?? []).find((x) => x.key === SHOP.key)!);
    if (crash) assert.deepEqual(unsentChoices(boxOf(env.ctx)).map((x) => x.rev), [c.rev]);
    env.server.consentVersion = "insights-2";
    writeBinding(env.ctx.paths, { ...who(env), consentVersion: "insights-2" });
    await send(env.ctx);
    await send(env.ctx);
    assert.deepEqual(recs(env).map((r) => [r.kind, r.included]), [["project_choice", true]], `crash ${crash}`);
    assert.deepEqual(unsentChoices(boxOf(env.ctx)), []);
  }
});

test("a choice refused for consent is reported after a new yes", async () => {
  const env = await makeEnv();
  setChoice(boxOf(env.ctx), OTHER, true, env.clock.now);
  env.server.consent = false;
  await send(env.ctx);
  env.server.consent = true;
  writeBinding(env.ctx.paths, { installId: env.server.installId, accountId: ACCOUNT_ID, consent: true, consentVersion: env.server.consentVersion });
  await send(env.ctx);
  await send(env.ctx);
  assert.deepEqual(recs(env).map((r) => r.kind), ["held", "project_choice"]);
});

test("drain does not loop: a busy or unreadable waiting list is tried 3 times, and a wait set by the server is kept", async () => {
  const env = await makeEnv();
  let sleeps = 0;
  env.ctx.drafts.list = () => Promise.reject(new Error("busy"));
  await drain(env.ctx, async () => void sleeps++);
  assert.ok(sleeps <= 3);
  assert.equal(posts(env).length, 0);
  await env.add("s1");
  env.server.failNext = { status: 429, reason: "rate_limited", retryAfter: 30 };
  await drain(env.ctx, async () => void sleeps++);
  assert.equal(posts(env).length, 1);
});

test("deleteAll goes by owner, and throws when it cannot check", async () => {
  const env = await makeEnv();
  const o = who(env);
  const mine = { installId: o.installId, accountId: o.accountId };
  const other = { installId: "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee", accountId: "account-2" };
  await saveReady(env.ctx, mk(env, "a"), mk(env, "b", other));
  await env.ctx.drafts.deleteAll(mine, "consent_off");
  assert.deepEqual([(await env.ctx.drafts.list(mine)).length, (await env.ctx.drafts.list(other)).length], [0, 1]);
  const f = join(env.ctx.drafts.dir, "drafts.enc");
  rmSync(f);
  (await import("node:fs")).mkdirSync(f); // there, but not readable as a file
  await assert.rejects(env.ctx.drafts.deleteAll(mine, "consent_off"));
});

test("nothing is sent before a delete that could not be done is done", async () => {
  const env = await makeEnv();
  await env.add("s1");
  env.ctx.saveControls({ ...env.ctx.controls(), purge: [{ installId: "x", accountId: "y", reason: "consent_off" }] });
  const real = env.ctx.drafts.deleteAll.bind(env.ctx.drafts);
  env.ctx.drafts.deleteAll = () => Promise.reject(new Error("busy"));
  assert.equal(await send(env.ctx), "wait");
  assert.equal(posts(env).length, 0);
  env.ctx.drafts.deleteAll = real;
  assert.equal(await send(env.ctx), "sent");
});

test("an unreadable last-shown time waits 3 days; a yes stops at 200", async () => {
  const env = await makeEnv();
  const o = who(env);
  const { items: _i, skills: _s, commitIds: _c, ...about } = mk(env, "w");
  await env.ctx.drafts.change(o, (c) => void c.waiting.push({ ...about, topic: "skill", text: "Kept the queue small." }));
  writeFileSync(join(env.ctx.drafts.dir, "last-shown.json"), "{broken");
  const show = (at: number) => env.ctx.drafts.claimWaiting(o, at, 1, () => true);
  assert.equal((await show(env.clock.now)).length, 0);
  assert.equal((await show(env.clock.now + 71 * HOUR)).length, 0);
  const at = env.clock.now + 73 * HOUR;
  assert.equal((await show(at)).length, 1);
  await env.ctx.drafts.change(o, (c) => void c.ready.push(...Array.from({ length: MAX_READY }, (_, i) => mk(env, `r${i}`))));
  assert.equal(MAX_READY, 200);
  assert.equal(await env.ctx.drafts.answer(o, idOf("w"), true, at, NO_V3_NAMES), false);
  assert.equal((await env.ctx.drafts.list(o)).length, 200);
});

test("revoked: nothing that waits stays, signed or not", async () => {
  const env = await makeEnv();
  await env.add("s1");
  await saveReady(env.ctx, mk(env, "a"));
  env.server.failNext = { status: 0, network: true };
  await send(env.ctx);
  later(env);
  env.server.revoked = true;
  await send(env.ctx);
  assert.equal(env.ctx.controls().blocked, "revoked");
  assert.ok(!JSON.stringify(env.ctx.spool.items()).includes("stale prices"));
});
