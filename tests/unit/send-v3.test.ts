// The v3 send path, written from the spec: contracts/openapi/ai-plugin.yaml (RecordV3) and LLD worklog-plugin AIP-B, D, E, 6.3.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { drain, send } from "../../src/cli/engine.js";
import { allChoices, markChoiceSent, setChoice, unsentChoices, type Choice } from "../../src/project/choices.js";
import { insightContent } from "../../src/record/build.js";
import { validateRecord, type RecordV3 } from "../../src/record/schema.js";
import { verify } from "../../src/cli/commands.js";
import { MAX_READY } from "../../src/insight/drafts.js";
import { readForm } from "../../src/insight/form.js";
import { saveInsight } from "../../src/insight/save.js";
import { NO_V3_NAMES } from "../../src/clean/v3.js";
import { readState, writeBinding } from "../../src/state/store.js";
import { boxOf, idOf, includeShop, ready, saveReady, SHOP, TEXT } from "../helpers/draft.js";
import { GOOD, OWNER, rig, ticket } from "../helpers/save.js";
import { ACCOUNT_ID, makeEnv, type Env } from "../helpers/env.js";
import { writeState } from "../helpers/state.js";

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
  assert.equal(await env.ctx.drafts.answer(o, idOf("w"), true, at, NO_V3_NAMES), "full");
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

// ---- review round 1

const choices = (env: Env): Choice[] => allChoices(boxOf(env.ctx));
const otherYes = (env: Env): string => {
  const c = setChoice(boxOf(env.ctx), OTHER, true, env.clock.now);
  markChoiceSent(boxOf(env.ctx), c);
  return c.ref;
};
const no = (env: Env, p: typeof OTHER | typeof SHOP = SHOP): void => void setChoice(boxOf(env.ctx), p, false, env.clock.now);
const lose = (env: Env, stored: boolean): void => void (env.server.failNext = stored ? { status: 0, afterStore: true } : { status: 0, network: true });
const told = (env: Env): unknown[] => recs(env).filter((r) => r.kind === "project_choice").map((r) => [r.project_ref, r.included]);
const spoolText = (env: Env): string => JSON.stringify(env.ctx.spool.events().events);

for (const stored of [true, false]) for (const off of ["first", "second", "first and third"]) test(`lost receipts of three, then off for the ${off} (server ${stored ? "holds all" : "holds none"}): the signed go alone, the No goes last`, async () => {
  const env = await makeEnv();
  const shop = includeShop(env.ctx).ref;
  const other = otherYes(env);
  const at = env.clock.now;
  const p = (n: string): string => (n === "b" ? other : shop);
  await saveReady(env.ctx, ...["a", "b", "c"].map((n, i) => mk(env, n, { projectId: p(n), createdAt: at + i })));
  lose(env, stored);
  await send(env.ctx);
  later(env);
  no(env, off === "second" ? OTHER : SHOP);
  const before = posts(env).length;
  for (let i = 0; i < 4; i++) {
    await send(env.ctx);
    later(env);
  }
  assert.equal(env.ctx.controls().blocked, undefined);
  assert.deepEqual(told(env), [[off === "second" ? other : shop, false]]);
  assert.equal(recs(env).at(-1)!.kind, "project_choice");
  const gone = off === "second" ? [other] : [shop];
  for (const b of posts(env).slice(before)) for (const ref of gone) assert.ok(!(JSON.parse(b) as { records: { record: RecordV3 }[] }).records.some((r) => r.record.kind === "insights" && r.record.project_ref === ref), "nothing of the project that is off");
  assert.equal(recs(env).filter((r) => r.kind === "insights").length, stored ? 3 : off === "second" ? 2 : 1, "the work of the other project is sent");
  assert.ok(verify(env.ctx, { line: () => undefined }));
});

for (const stored of [true, false]) for (const answer of [{ status: 503, reason: "unavailable" }, { status: 403, reason: "install_paused" }, { status: 429, reason: "rate_limited", retryAfter: 1 }]) for (const off of [true, false]) test(`lost receipt (${stored ? "stored" : "not stored"}), then ${answer.status}, then ${off ? "off" : "nothing"}: the seq is never used again`, async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  await saveReady(env.ctx, mk(env, "a"));
  lose(env, stored);
  await send(env.ctx);
  later(env);
  env.server.failNext = answer;
  await send(env.ctx);
  later(env);
  if (off) no(env);
  env.ctx.info = { ...env.ctx.info, pluginVersion: "0.2.1" }; // an update in between
  await send(env.ctx);
  assert.equal(env.ctx.controls().blocked, undefined);
  assert.deepEqual(kinds(env), off ? [stored ? [1, "insights", undefined] : [1, "held", "receipt_lost"], [2, "project_choice", undefined]] : [[1, "insights", undefined]]);
  if (off) assert.ok(!spoolText(env).includes("stale prices"), "no text is kept");
  assert.ok(verify(env.ctx, { line: () => undefined }));
});

test("a 5xx after the server stored it, then off: the server is asked, the seq is not used again", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  await saveReady(env.ctx, mk(env, "a"));
  const real = env.server.fetch;
  env.ctx.fetchImpl = async (u, i) => {
    const r = await real(u, i);
    return u.endsWith("/records") && r.status === 200 ? { ...r, status: 502, text: async () => "<html>" } : r;
  };
  await send(env.ctx);
  env.ctx.fetchImpl = real;
  later(env);
  no(env);
  await send(env.ctx);
  assert.equal(env.ctx.controls().blocked, undefined);
  assert.deepEqual(kinds(env), [[1, "insights", undefined], [2, "project_choice", undefined]]);
});

test("stored, receipt lost for 8 days, refused as too old: the server is asked and the chain goes on", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  await saveReady(env.ctx, mk(env, "a"));
  lose(env, true);
  await send(env.ctx);
  env.clock.now += 8 * 24 * HOUR;
  env.server.failNext = { status: 422, reason: "record_too_old", index: 0 };
  await saveReady(env.ctx, mk(env, "b"));
  await send(env.ctx);
  assert.equal(env.ctx.controls().blocked, undefined);
  assert.deepEqual(kinds(env), [[1, "insights", undefined], [2, "insights", undefined]]);
});

/** Runs `what` in the middle of a request. */
function during(env: Env, hit: (url: string, n: number) => boolean, what: () => void): void {
  const real = env.server.fetch;
  let n = 0;
  env.ctx.fetchImpl = async (u, i) => {
    if (u.endsWith("/records")) n++;
    if (!hit(u, n)) return real(u, i);
    what();
    return real(u, i);
  };
}
const pause = (env: Env): void => writeState(env.ctx.paths.stateFile, { ...readState(env.ctx.paths.stateFile), global: "paused" });
const STOPS: [string, (e: Env) => void][] = [["a No", (e) => no(e)], ["a pause", pause]];

for (const [name, stop] of STOPS) test(`${name} while the sign-in is refreshed: nothing is signed or sent`, async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  await saveReady(env.ctx, mk(env, "a"));
  later(env); // the token is over
  let done = false;
  during(env, (u) => u.endsWith("/token") && !done, () => { done = true; stop(env); });
  await send(env.ctx);
  assert.ok(done);
  assert.ok(!posts(env).join().includes("stale prices"));
  assert.ok(!env.ctx.spool.events().events.some((e) => e.t === "signed" && e.env.record.kind === "insights"));
  if (name === "a No") assert.ok(!spoolText(env).includes("stale prices"), "deleted");
  else assert.equal(env.ctx.spool.items()[0]!.state, "pending");
});

for (const [name, stop] of STOPS) for (const at of ["401", "nonce"]) test(`${name} before the second try after a ${at}: it is not sent`, async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  await saveReady(env.ctx, mk(env, "a"));
  if (at === "401") env.server.failNext = { status: 401, reason: "invalid_token" };
  else env.server.failNext = { status: 401, reason: "dpop_nonce_required" };
  let done = false;
  during(env, (u) => (at === "401" ? u.endsWith("/token") : u.endsWith("/records")) && !done, () => { done = true; stop(env); });
  const before = posts(env).length;
  await send(env.ctx);
  assert.ok(done);
  assert.equal(posts(env).slice(before).filter((b) => b.includes("stale prices")).length, 1, "only the one that was under way");
  assert.equal(env.server.accepted.filter((e) => e.record.kind === "insights").length, 0);
  assert.equal(env.ctx.spool.items().filter((i) => i.state === "signed").length, 0);
});

test("a pause after the first request: the second is not sent; after resume the rest goes", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  await saveReady(env.ctx, ...Array.from({ length: 60 }, (_, n) => mk(env, `x${n}`, { createdAt: env.clock.now + n })));
  const real = env.server.fetch;
  env.ctx.fetchImpl = async (u, i) => {
    const r = await real(u, i);
    if (u.endsWith("/records")) pause(env);
    return r;
  };
  await send(env.ctx);
  const n = env.server.accepted.length;
  assert.ok(n > 0 && n <= 50, String(n));
  writeState(env.ctx.paths.stateFile, { ...readState(env.ctx.paths.stateFile), global: "on" });
  env.ctx.fetchImpl = real;
  await send(env.ctx);
  assert.equal(env.server.accepted.length, 60);
});

for (const [name, stop] of STOPS) test(`${name} while the server refuses: no gap is signed for it`, async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  await saveReady(env.ctx, mk(env, "a"));
  env.server.failNext = { status: 422, reason: "usage_implausible", index: 0 };
  during(env, (u) => u.endsWith("/records"), () => stop(env));
  await send(env.ctx);
  assert.deepEqual(recs(env).filter((r) => r.kind !== "project_choice"), []);
  assert.equal(env.ctx.spool.events().events.filter((e) => e.t === "signed" && e.env.record.kind === "held").length, 0);
});

for (const how of ["expired", "held", "receipt_lost"]) test(`a No that ended as ${how} is told later, once`, async () => {
  const env = await makeEnv();
  const ref = includeShop(env.ctx).ref;
  no(env);
  if (how === "expired") env.clock.now += 8 * 24 * HOUR;
  if (how === "held") env.server.failNext = { status: 422, reason: "usage_implausible", index: 0 };
  if (how === "receipt_lost") {
    lose(env, false);
    await send(env.ctx);
    later(env);
    const b = who(env);
    env.server.consentVersion = "insights-2";
    writeBinding(env.ctx.paths, { ...b, consentVersion: "insights-2" });
  }
  await send(env.ctx);
  for (let i = 0; i < 4; i++) {
    env.clock.now += 25 * HOUR;
    await send(env.ctx);
  }
  assert.deepEqual(told(env), [[ref, false]]);
  assert.deepEqual(unsentChoices(boxOf(env.ctx)), []);
  assert.equal(recs(env).length, 2, "one gap, one choice");
});

test("a No the server keeps refusing costs one gap a day, so it never uses up the day's gaps", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  no(env);
  const real = env.server.fetch;
  env.ctx.fetchImpl = async (u, i) => {
    if (u.endsWith("/records") && i.body!.includes('"project_choice"')) env.server.failNext = { status: 422, reason: "usage_implausible", index: 0 };
    return real(u, i);
  };
  for (let i = 0; i < 6; i++) {
    await send(env.ctx);
    later(env);
  }
  assert.equal(recs(env).length, 1);
});

test("a No with a lost receipt under an older install is told under the new one", async () => {
  const env = await makeEnv();
  const c = includeShop(env.ctx);
  no(env);
  const rev = choices(env).find((x) => x.ref === c.ref)!.rev;
  env.ctx.spool.append({ t: "lost", id: `choice:${rev}:insights-1`, at: env.clock.now, install_id: "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee", seq: 1, prev_hash: "0".repeat(64), record_hash: "1".repeat(64) });
  await send(env.ctx);
  assert.deepEqual(told(env), [[c.ref, false]]);
});

for (const broken of ["key gone", "key short", "key not readable", "choice not readable", "choices not readable"]) for (const signed of [false, true]) test(`${broken}${signed ? ", bytes left signed" : ""}: nothing is sent and the drafts wait`, async () => {
  const env = await makeEnv();
  await env.add("s1");
  await saveReady(env.ctx, mk(env, "a"));
  const ask = join(env.ctx.paths.root, "ask");
  if (signed) {
    lose(env, false);
    await send(env.ctx);
    later(env);
  }
  const dir = broken.startsWith("choice") ? join(ask, "choices") : ask;
  const file = broken === "choice not readable" ? join(dir, readdirSync(dir)[0]!) : broken === "choices not readable" ? dir : join(ask, "key");
  const aside = `${file}.aside`;
  renameSync(file, broken === "choice not readable" ? `${file}.tmp` : aside);
  if (broken === "key short") writeFileSync(file, "x");
  if (broken === "key not readable" || broken === "choice not readable") mkdirSync(file);
  if (broken === "choices not readable") writeFileSync(file, "x");
  const before = posts(env).length;
  await send(env.ctx);
  assert.equal(posts(env).length, before, "nothing is sent");
  assert.ok(spoolText(env).includes("stale prices"), "kept");
  rmSync(file, { recursive: true, force: true });
  renameSync(broken === "choice not readable" ? `${file}.tmp` : aside, file);
  await send(env.ctx);
  assert.equal(recs(env).filter((r) => r.kind === "insights").length, 2);
});

for (const where of ["drafts", "spool", "signed"]) test(`No, then Yes before the next send: work of the old Yes in the ${where} is not sent, new work is`, async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  await saveReady(env.ctx, mk(env, "a"));
  if (where !== "drafts") {
    if (where === "signed") lose(env, false);
    else env.server.failNext = { status: 429, reason: "rate_limited", retryAfter: 1 };
    await send(env.ctx);
    later(env);
  }
  const before = posts(env).length;
  no(env);
  setChoice(boxOf(env.ctx), SHOP, true, env.clock.now);
  await saveReady(env.ctx, mk(env, "n", { items: [{ topic: "skill", text: "Split an invented job into steps.", asked: false }] }));
  await send(env.ctx);
  await send(env.ctx);
  assert.ok(!posts(env).slice(before).join().includes("stale prices"));
  assert.ok(posts(env).slice(before).join().includes("invented job"));
  assert.ok(!spoolText(env).includes("stale prices"), "deleted");
});

test("Yes again without a No keeps what waits", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  await saveReady(env.ctx, mk(env, "a"));
  setChoice(boxOf(env.ctx), SHOP, true, env.clock.now);
  await send(env.ctx);
  assert.ok(posts(env).join().includes("stale prices"));
});

test("the save tool keeps the Yes it was saved under", async () => {
  const r = rig();
  const t = "A".repeat(32);
  r.tokens.set(t, ticket());
  r.project = async () => ({ allowed: true, names: NO_V3_NAMES, yes: "yes-1" });
  await saveInsight(r, { token: t, items: [{ topic: "skill", text: GOOD, ask_user: false }, { topic: "skill", text: "Kept the queue small.", ask_user: true }] });
  const { ready: [d], waiting: [w] } = (await r.drafts.change(OWNER, (c) => c))!;
  assert.deepEqual([d!.yes, w!.yes], ["yes-1", "yes-1"]);
});

test("text is put in one form before the filter and the length check: what is sent is what was screened", async () => {
  const form = (text: string) => readForm({ token: "t", items: [{ topic: "skill", text, ask_user: false }] });
  const nfd = "é";
  const got = form(`Caf${nfd} invented.`);
  assert.ok(got.ok && got.form.items[0]!.text === "Café invented.");
  assert.ok(form(nfd.repeat(600)).ok, "600 characters as they are sent");
  assert.ok(form("한".repeat(600)).ok, "600 characters that were 1800 pieces");
  assert.ok(!form(nfd.repeat(601)).ok);
  assert.ok(!form("क़".repeat(400)).ok, "400 characters that become 800");
  // the one who builds the record changes nothing after the filter
  const env = await makeEnv();
  includeShop(env.ctx);
  const d = mk(env, "a", { items: [{ topic: "skill", text: got.form.items[0]!.text, asked: false }] });
  const c = insightContent(d)!;
  assert.ok(c.kind === "insights" && c.items[0]!.text === d.items[0]!.text);
  const raw = insightContent({ ...d, items: [{ topic: "skill", text: nfd, asked: false }] })!;
  assert.ok(raw.kind === "insights" && raw.items[0]!.text === nfd);
});

// ---- review round 2

/** Every request with content of a project that is off at that moment is noted. */
function watchOff(env: Env): { bad: string[] } {
  const out = { bad: [] as string[] };
  const real = env.server.fetch;
  env.ctx.fetchImpl = async (u, i) => {
    if (u.endsWith("/records")) {
      const off = new Set(choices(env).filter((c) => !c.included).map((c) => c.ref));
      for (const r of (JSON.parse(i.body!) as { records: { record: RecordV3 }[] }).records) if (r.record.kind === "insights" && off.has(r.record.project_ref!)) out.bad.push(i.body!);
    }
    return real(u, i);
  };
  return out;
}

async function settle(env: Env, n = 4): Promise<void> {
  for (let i = 0; i < n; i++) {
    await send(env.ctx);
    later(env);
  }
}

/** One set of bytes per seq on the server, the chain whole, every choice told, nothing left over. */
function whole(env: Env, want: unknown[]): void {
  assert.equal(env.ctx.controls().blocked, undefined);
  assert.deepEqual(recs(env).map((r) => r.kind), want);
  assert.deepEqual(recs(env).map((r) => r.seq), recs(env).map((_, n) => n + 1));
  assert.deepEqual(unsentChoices(boxOf(env.ctx)), []);
  assert.ok(!env.ctx.spool.items().some((i) => ["pending", "signed", "lost", "held"].includes(i.state)));
  assert.ok(verify(env.ctx, { line: () => undefined }));
}

for (const second of [true, false]) test(`stored without a receipt, then a network error (second request ${second ? "stored" : "not stored"}), then off: the server is asked first, the No is told`, async () => {
  const env = await makeEnv();
  const shop = includeShop(env.ctx).ref;
  const other = otherYes(env);
  await saveReady(env.ctx, mk(env, "a"));
  lose(env, true);
  await send(env.ctx);
  later(env);
  await saveReady(env.ctx, mk(env, "b"), mk(env, "c", { projectId: other, createdAt: env.clock.now + 1 }));
  lose(env, second);
  await send(env.ctx);
  later(env);
  no(env);
  const seen = watchOff(env);
  await settle(env);
  whole(env, second ? ["insights", "insights", "insights", "project_choice"] : ["insights", "insights", "project_choice"]);
  assert.deepEqual(told(env), [[shop, false]]);
  assert.deepEqual(seen.bad, []);
});

for (const stored of [true, false]) test(`the question itself loses its receipt (server ${stored ? "took it" : "did not"}) with signed bytes behind it: it goes alone again`, async () => {
  const env = await makeEnv();
  const shop = includeShop(env.ctx).ref;
  const other = otherYes(env);
  await saveReady(env.ctx, mk(env, "a"), mk(env, "c", { projectId: other, createdAt: env.clock.now + 1 }));
  lose(env, false);
  await send(env.ctx);
  later(env);
  no(env);
  lose(env, stored);
  await send(env.ctx);
  later(env);
  await settle(env);
  whole(env, ["held", "insights", "project_choice"]);
  assert.deepEqual(told(env), [[shop, false]]);
});

test("the first of three is refused for its text after a lost receipt, the second is off: what came behind it is not stored", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  const other = otherYes(env);
  await saveReady(env.ctx, ...["a", "b", "c"].map((n, i) => mk(env, n, { projectId: n === "b" ? other : shopRef(env), createdAt: env.clock.now + i })));
  lose(env, false);
  await send(env.ctx);
  later(env);
  no(env, OTHER);
  env.server.failNext = { status: 422, reason: "injection_screen", index: 0 };
  await settle(env);
  whole(env, ["held", "insights", "project_choice"]);
  assert.deepEqual(told(env), [[other, false]]);
});

test("a question too old to be taken is asked again with today's date", async () => {
  const env = await makeEnv();
  const shop = includeShop(env.ctx).ref;
  await saveReady(env.ctx, mk(env, "a"));
  lose(env, false);
  await send(env.ctx);
  later(env);
  no(env);
  lose(env, false);
  await send(env.ctx); // the question
  env.clock.now += 8 * 24 * HOUR;
  await settle(env);
  assert.deepEqual(told(env), [[shop, false]]);
  whole(env, ["held", "expired", "project_choice"]); // the No itself had become too old too
});

test("a question that is always too old stops, it does not loop", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  await saveReady(env.ctx, mk(env, "a"));
  lose(env, false);
  await send(env.ctx);
  later(env);
  no(env);
  const real = env.server.fetch;
  env.ctx.fetchImpl = async (u, i) => {
    if (u.endsWith("/records")) env.server.failNext = { status: 422, reason: "record_too_old", index: 0 };
    return real(u, i);
  };
  const before = posts(env).length;
  await settle(env);
  assert.ok(posts(env).length - before <= 2);
  assert.equal(env.ctx.controls().blocked, "needs_reset");
});

test("a No whose place the server holds only as a gap is not told yet: it is told", async () => {
  const env = await makeEnv();
  const shop = includeShop(env.ctx).ref;
  no(env);
  env.clock.now += 8 * 24 * HOUR; // its gap is `expired`
  lose(env, true);
  await send(env.ctx);
  env.clock.now += 8 * 24 * HOUR;
  env.server.failNext = { status: 422, reason: "record_too_old", index: 0 }; // before the server looks what it holds
  await settle(env);
  assert.deepEqual(told(env), [[shop, false]]);
  whole(env, ["expired", "project_choice"]);
});

test("a choice file is damaged: what was signed before it still goes, its own bytes never, and after the age limit all else goes", async () => {
  const env = await makeEnv();
  const shop = includeShop(env.ctx).ref;
  const other = otherYes(env);
  await saveReady(env.ctx, mk(env, "a", { projectId: other }), mk(env, "b", { createdAt: env.clock.now + 1 }), mk(env, "c", { projectId: other, createdAt: env.clock.now + 2 }));
  lose(env, false);
  await send(env.ctx);
  later(env);
  const box = boxOf(env.ctx);
  writeFileSync(box.path(`choices/${box.name(SHOP.key)}`), "damaged");
  no(env, OTHER);
  setChoice(box, OTHER, true, env.clock.now); // a new Yes: the old work of it is deleted, the choice waits
  const before = posts(env).length;
  await settle(env);
  for (const at of [0, 8 * 24 * HOUR]) {
    env.clock.now += at;
    await settle(env);
    for (const b of posts(env).slice(before)) assert.ok(!b.includes(shop), "never what a No may cover");
    assert.equal(env.ctx.controls().blocked, undefined);
  }
  assert.deepEqual(told(env), [[other, true]]);
  assert.deepEqual(unsentChoices(box), []);
  assert.ok(!spoolText(env).includes(shop));
  assert.ok(verify(env.ctx, { line: () => undefined }));
});

test("a choice file is damaged: the run before its bytes is sent at once, the rest waits", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  const other = otherYes(env);
  await saveReady(env.ctx, mk(env, "a", { projectId: other }), mk(env, "b", { createdAt: env.clock.now + 1 }), mk(env, "c", { projectId: other, createdAt: env.clock.now + 2 }));
  lose(env, false);
  await send(env.ctx);
  later(env);
  const box = boxOf(env.ctx);
  writeFileSync(box.path(`choices/${box.name(SHOP.key)}`), "damaged");
  await settle(env);
  assert.deepEqual(recs(env).map((r) => r.project_ref), [other]);
  assert.equal(env.ctx.spool.items().filter((i) => i.state !== "sent").length, 2, "nothing is lost yet");
});

// ---- the real server's order: the age is checked before it looks what it holds

const TOO_OLD = 8 * 24 * HOUR;
for (const a of [true, false]) for (const q of [true, false]) for (const times of a || q ? [1] : [1, 2]) test(`record ${a ? "stored" : "not stored"}, question ${!a && q ? "stored" : "not stored"}, no receipt for either, then too old (${times}): the chain goes on and the No is told`, async () => {
  const env = await makeEnv();
  const shop = includeShop(env.ctx).ref;
  const other = otherYes(env);
  await saveReady(env.ctx, mk(env, "a"));
  lose(env, a);
  await send(env.ctx);
  later(env);
  no(env);
  for (let i = 0; i < times; i++) {
    lose(env, q && !a);
    await send(env.ctx); // the question
    env.clock.now += TOO_OLD;
  }
  await saveReady(env.ctx, mk(env, "n", { projectId: other }));
  await settle(env, 6);
  assert.deepEqual(told(env), [[shop, false]]);
  whole(env, recs(env).map((r) => r.kind));
  assert.equal(recs(env)[0]!.kind, a ? "insights" : "held");
  assert.ok(recs(env).some((r) => r.kind === "insights" && r.project_ref === other), "new work goes too");
});

for (const stored of [1, 2]) test(`two questions in a row lost their receipts and got too old, the server holds number ${stored}`, async () => {
  const env = await makeEnv();
  const shop = includeShop(env.ctx).ref;
  await saveReady(env.ctx, mk(env, "a"));
  lose(env, false);
  await send(env.ctx);
  later(env);
  no(env);
  lose(env, stored === 1);
  await send(env.ctx);
  env.clock.now += TOO_OLD;
  // the first is refused as too old, then the second is made and gets no answer
  const real = env.server.fetch;
  let n = 0;
  env.ctx.fetchImpl = async (u, i) => {
    if (u.endsWith("/records") && ++n === 2) lose(env, stored === 2);
    return real(u, i);
  };
  await send(env.ctx);
  assert.equal(n, 2);
  env.ctx.fetchImpl = real;
  env.clock.now += TOO_OLD;
  await settle(env, 6);
  assert.deepEqual(told(env), [[shop, false]]);
  whole(env, recs(env).map((r) => r.kind));
});

test("a No whose own record and question both lost their receipts and got too old: it is told", async () => {
  const env = await makeEnv();
  const shop = includeShop(env.ctx).ref;
  no(env);
  lose(env, false);
  await send(env.ctx);
  env.clock.now += TOO_OLD; // refused as too old, so the server is asked; the question is stored without a receipt
  const real = env.server.fetch;
  let n = 0;
  env.ctx.fetchImpl = async (u, i) => {
    if (u.endsWith("/records") && ++n === 2) lose(env, true);
    return real(u, i);
  };
  await send(env.ctx);
  assert.equal(n, 2);
  env.ctx.fetchImpl = real;
  env.clock.now += TOO_OLD;
  await settle(env, 6);
  assert.deepEqual(told(env), [[shop, false]]);
  whole(env, recs(env).map((r) => r.kind));
});
