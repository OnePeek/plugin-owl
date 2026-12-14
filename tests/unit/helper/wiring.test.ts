// The helper joined to the hooks (LLD 4c): Owl's sealed hourly copy, the review store and its plain markers, answered
// reviews becoming the job's one report, next_insight_at on the server clock, and the drain running the helper's pass.
// Invented data only.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { noteServerClock } from "../../../src/ask/clock.js";
import { waitingFor } from "../../../src/ask/waiting.js";
import { applyAnswers, send } from "../../../src/cli/engine.js";
import { BOX_EXPIRY_MS, openItems } from "../../../src/ask/items.js";
import { reviewAtPrompt } from "../../../src/ask/review.js";
import { NO_V3_NAMES } from "../../../src/clean/v3.js";
import { reviewWaiting } from "../../../src/mcp/review.js";
import { drainWithHelper } from "../../../src/cli/drain.js";
import { onAsk, type HookOut } from "../../../src/hook/ask.js";
import type { Paths } from "../../../src/paths.js";
import { CtxLocal, type HelperWiring } from "../../../src/helper/ctx.js";
import { ReviewWaitingStore } from "../../../src/helper/review.js";
import { projectRef } from "../../../src/jobs/id.js";
import { keepReported, reportedFor } from "../../../src/jobs/reported.js";
import { answeredYes, type Waiting } from "../../../src/jobs/waiting.js";
import type { RecordV4 } from "../../../src/record/schema.js";
import { readState, type Box } from "../../../src/state/store.js";
import { writeState } from "../../helpers/state.js";
import { boxOf, includeShop, ready, saveReady, SHOP } from "../../helpers/draft.js";
import { makeEnv } from "../../helpers/env.js";
import { answer, DAY, FakeRunner, KEY, world } from "../../helpers/owl-world.js";

const HOUR = 3_600_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const diskText = (root: string): string => readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name), "latin1")).join("\n");

test("hourly copy: sealed, written once per id, read by project and window, gone after 7 days", async () => {
  const env = await makeEnv();
  const box = boxOf(env.ctx);
  const now = env.clock.now;
  const nine = Date.parse("2026-11-20T09:00:00Z");
  keepReported(box, "d1", "ref-a", nine, ["Built the cart page."], now);
  keepReported(box, "d1", "ref-a", nine, ["Built the cart page."], now);
  keepReported(box, "d2", "ref-a", nine + HOUR, ["Fixed the totals."], now);
  keepReported(box, "d3", "ref-b", nine, ["Another project."], now);
  keepReported(box, "d4", "ref-a", nine, [], now);
  assert.deepEqual(reportedFor(box, "ref-a", "2026-11-20T00:00:00Z", "2026-11-21T00:00:00Z"), ["Built the cart page.", "Fixed the totals."], "same id once, other project out, empty one not written");
  assert.deepEqual(reportedFor(box, "ref-a", iso(nine + HOUR), "2026-11-21T00:00:00Z"), ["Fixed the totals."], "the window's start is inclusive");
  assert.deepEqual(reportedFor(box, "ref-a", "2026-11-20T00:00:00Z", iso(nine + HOUR)), ["Built the cart page."], "the window's end is exclusive");
  assert.ok(!diskText(env.ctx.paths.root).includes("Built the cart page."), "no plain text on disk");
  keepReported(box, "d5", "ref-a", nine + 8 * DAY, ["Later work."], nine + 8 * DAY);
  assert.deepEqual(reportedFor(box, "ref-a", "2026-01-01T00:00:00Z", "2027-01-01T00:00:00Z"), ["Later work."], "entries past 7 days go");
});

test("hourly copy: the hourly draft's items are kept when the draft goes into the spool", async () => {
  const env = await makeEnv();
  const c = includeShop(env.ctx);
  await saveReady(env.ctx, ready("h1", env.clock.now, boxOf(env.ctx).who, c.ref));
  await send(env.ctx);
  assert.deepEqual(reportedFor(boxOf(env.ctx), c.ref, "2026-11-20T00:00:00Z", "2026-11-21T00:00:00Z"), ["Fixed invented stale prices after bulk updates by versioning cache entries."]);
});

const J1 = "a".repeat(64);
const J2 = "b".repeat(64);
const waitingOf = (jobIdHex: string, at: number, texts: string[]): Waiting => ({
  job_id: jobIdHex, kind: "daily", project_ref: "keyed-ref", state: "waiting_review", kept: [{ topic: "highlight", text: "Kept item.", ask_user: false }],
  flagged: texts.map((text) => ({ topic: "highlight", text, ask_user: true })), skills: ["TypeScript"], made_at: iso(at), root: SHOP.path,
});

test("review store: put marks the project, answers fill in, the marker clears when none is left; older than 7 days is not offered", async () => {
  const env = await makeEnv();
  const c = includeShop(env.ctx);
  const box: Box = boxOf(env.ctx);
  const store = new ReviewWaitingStore(box, env.ctx.paths);
  const now = env.clock.now;
  store.put(waitingOf(J1, now, ["Led the schema change.", "Mentored a new teammate."]));
  assert.equal(waitingFor(env.ctx.paths, c.ref, now), true, "the hook's plain marker");
  assert.equal(store.count(), 2);
  const items = await store.waiting(c.ref, now);
  assert.deepEqual(items.map((i) => [i.id, i.kind, i.text]), [[`${J1}:0`, "daily", "Led the schema change."], [`${J1}:1`, "daily", "Mentored a new teammate."]]);
  assert.deepEqual(await store.waiting("other-ref", now), []);
  await store.settle([{ id: `${J1}:0`, yes: true }, { id: "not-an-id", yes: true }, { id: `${J1}:9`, yes: true }], now);
  assert.equal(store.count(), 1);
  assert.equal(waitingFor(env.ctx.paths, c.ref, now), true);
  assert.equal(answeredYes(store.get(J1)!), undefined, "not every item answered yet");
  await store.settle([{ id: `${J1}:1`, yes: false }, { id: `${J1}:0`, yes: false }], now);
  assert.deepEqual([...answeredYes(store.get(J1)!)!], [0], "the first answer stays");
  assert.equal(waitingFor(env.ctx.paths, c.ref, now), false, "nothing left to answer: marker cleared");
  assert.deepEqual(await store.waiting(c.ref, now), []);
  store.put(waitingOf(J2, now, ["Ran the release."]));
  assert.equal(waitingFor(env.ctx.paths, c.ref, now), true);
  assert.deepEqual(await store.waiting(c.ref, now + 7 * DAY), [], "past 7 days: not offered");
  store.remove(J2);
  assert.equal(waitingFor(env.ctx.paths, c.ref, now), false, "removed: marker cleared");
  assert.ok(!diskText(env.ctx.paths.root).includes("Led the schema change."), "items stay sealed");
});

test("answered review: when every flagged item has an answer the helper writes the job's one report (Yes kept, No left out)", async () => {
  const w = world();
  const REF = projectRef(KEY, undefined, "/work/app");
  w.server.projects = [{ project_ref: REF, past: "covered", last_daily_date: "2026-12-02", last_hourly_at: null, jobs_today: { daily: 0, past: 0 } }];
  w.runner.ends = [{ kind: "answer", stdout: answer([{ topic: "highlight", text: "Shipped the search page.", ask_user: false }, { topic: "skill", text: "Led the data model change.", ask_user: true }, { topic: "skill", text: "Paired on the cache.", ask_user: true }]) }];
  await w.helper().pass({ sessionStart: true });
  const id = w.ledger().scan().jobs[0]!.id;
  assert.equal(w.ledger().get(id)?.kind, "daily");
  const wt = w.waiting.get(id)!;
  w.waiting.put({ ...wt, answers: { "0": true } });
  await w.helper().pass();
  assert.equal(w.outbox.put_.length, 0, "one answer of two: still waiting");
  w.waiting.put({ ...w.waiting.get(id)!, answers: { "0": true, "1": false } });
  w.clock.t += 31 * 60_000; // LLD 4e cadence: the send goes at the next paced pass (1800 s when the answer has no interval)
  await w.helper().pass();
  assert.deepEqual(w.outbox.put_.map((p) => p.report), [{ outcome: "insights", items: [{ topic: "highlight", text: "Shipped the search page.", ask_user: false }, { topic: "skill", text: "Led the data model change.", ask_user: true }], skills: ["TypeScript"] }]);
  assert.equal(w.waiting.get(id), undefined, "the wait ends");
  assert.equal(w.ledger().get(id)?.state, "acked");
});

test("next_insight_at: an hour after the project's last claim, on the server clock; none before a claim, none while paused", async () => {
  const env = await makeEnv();
  const c = includeShop(env.ctx);
  const local = new CtxLocal(env.ctx);
  assert.equal(local.nextHourlyAt(), undefined, "no claim yet");
  const box = boxOf(env.ctx);
  const at = env.clock.now;
  box.write(`claims/${box.name(c.key)}/1`, { at });
  assert.equal(local.nextHourlyAt(), iso(at + HOUR), "server clock unknown: offset 0");
  noteServerClock(env.ctx.paths, at + 5 * 60_000, at);
  assert.equal(local.nextHourlyAt(), iso(at + HOUR + 5 * 60_000), "the server is 5 minutes ahead");
  env.clock.now = at + 2 * HOUR;
  assert.equal(local.nextHourlyAt(), iso(at + 2 * HOUR + 5 * 60_000), "a time already past is now");
  writeState(env.ctx.paths.stateFile, { ...readState(env.ctx.paths.stateFile), global: "paused" });
  assert.equal(local.nextHourlyAt(), undefined);
});

const git = async (args: readonly string[]): Promise<string | undefined> => (args.includes("config") ? "me@example.test\n" : args.includes("log") ? "2026-11-18T10:00:00+00:00\x1fAdd search page\n 3 files changed\n" : undefined);
const wiringWith = (runner: FakeRunner): HelperWiring => ({ git, run: { runner: runner.fn, claude: () => "/usr/local/bin/claude", env: { PATH: "/bin" }, templates: { past: "{{SINCE}}\n{{CHATS}}\n{{ADDRESSES}}\n{{REPORTED}}", daily: "{{SINCE}}\n{{CHATS}}\n{{ADDRESSES}}\n{{REPORTED}}" }, reported: () => [] } });
const noSleep = async (): Promise<void> => undefined;

test("drain: the helper's pass runs first (heartbeat, past run, schema 4 send), then the hourly sends", async () => {
  const env = await makeEnv();
  const c = includeShop(env.ctx);
  await saveReady(env.ctx, ready("h1", env.clock.now, boxOf(env.ctx).who, c.ref));
  const runner = new FakeRunner();
  runner.ends.push({ kind: "answer", stdout: answer([{ topic: "highlight", text: "Built a search page for products.", ask_user: false }]) });
  await drainWithHelper(env.ctx, { helper: true, sessionStart: true }, () => wiringWith(runner), noSleep);
  assert.equal(env.server.heartbeats.length, 1);
  const schemas = env.server.accepted.map((e) => (e.record as RecordV4).schema);
  assert.ok(env.server.accepted.some((e) => (e.record as RecordV4).kind === "past"), `the past report went: ${schemas.join(", ")}`);
  assert.ok(env.server.accepted.some((e) => (e.record as { kind?: string }).kind === "insight" || JSON.stringify(e.record).includes("hourly")), "the hourly draft went");
});

test("drain: no helper for other tools and none when the install is broken; the hourly sends still go", async () => {
  for (const o of [{ helper: false, wiring: true }, { helper: true, wiring: false }]) {
    const env = await makeEnv();
    const c = includeShop(env.ctx);
    await saveReady(env.ctx, ready("h1", env.clock.now, boxOf(env.ctx).who, c.ref));
    const runner = new FakeRunner();
    await drainWithHelper(env.ctx, { helper: o.helper, sessionStart: true }, () => (o.wiring ? wiringWith(runner) : undefined), noSleep);
    assert.equal(env.server.heartbeats.length, 0);
    assert.equal(runner.calls.length, 0);
    assert.ok(env.server.accepted.length > 0, "the hourly draft went");
  }
});

/** The hook before Claude's AskUserQuestion with the review tool's box, exactly: undefined when the box may be drawn. */
const draw = (env: { ctx: { paths: Paths }; clock: { now: number } }, reply: string, sid: string, call = "call-1"): HookOut | undefined => {
  const input = JSON.parse(reply.slice(reply.indexOf("{"))) as Record<string, unknown>;
  return onAsk({ hook_event_name: "PreToolUse", session_id: sid, cwd: SHOP.path, tool_name: "AskUserQuestion", tool_use_id: call, tool_input: input }, env.ctx.paths, true, env.clock.now);
};
const stop = (env: { ctx: { paths: Paths }; clock: { now: number } }, sid: string): HookOut | undefined => onAsk({ hook_event_name: "Stop", session_id: sid, cwd: SHOP.path }, env.ctx.paths, true, env.clock.now);

test("review note: given at the first prompt of a chat at which items wait, then never again in that chat", async () => {
  const env = await makeEnv();
  const c = includeShop(env.ctx);
  const box = boxOf(env.ctx);
  const store = new ReviewWaitingStore(box, env.ctx.paths);
  assert.equal(reviewAtPrompt(box, "chat-1", c.key, env.clock.now), undefined, "nothing waits at the chat's first prompt");
  store.put(waitingOf(J1, env.clock.now, ["Led the schema change."])); // the past job of the chat that ran connect is written
  assert.match(reviewAtPrompt(box, "chat-1", c.key, env.clock.now) ?? "", /review_waiting/, "the same chat gets the note once items wait");
  assert.equal(reviewAtPrompt(box, "chat-1", c.key, env.clock.now), undefined, "once per chat");
});

test("review box for daily and past items: offered once drawn; closed or left unanswered it is a No at once and never offered again", async () => {
  const env = await makeEnv();
  const c = includeShop(env.ctx);
  const box = boxOf(env.ctx);
  const store = new ReviewWaitingStore(box, env.ctx.paths);
  store.put(waitingOf(J1, env.clock.now, ["Led the schema change.", "Mentored a new teammate."]));
  const deps = { paths: env.ctx.paths, store, now: () => env.clock.now, names: async () => NO_V3_NAMES };
  const note = reviewAtPrompt(box, "chat-1", c.key, env.clock.now);
  const token = /token "([A-Za-z0-9_-]{32})"/.exec(note ?? "")?.[1];
  assert.ok(token, "the first prompt gets the review note");
  const shown = await reviewWaiting(deps, { token });
  assert.match(shown.text, /For the person to review: 2\./);
  assert.equal((await store.waiting(c.ref, env.clock.now)).length, 2, "not offered before the box is drawn");
  assert.equal(draw(env, shown.text, "chat-1"), undefined, "the exact box may be drawn");
  await applyAnswers(env.ctx);
  assert.deepEqual(await store.waiting(c.ref, env.clock.now), [], "offered once: not offered again");
  assert.equal(waitingFor(env.ctx.paths, c.ref, env.clock.now), false, "the next chat gets no note for them");
  assert.equal(answeredYes(store.get(J1)!), undefined, "the box may still be answered");
  env.clock.now += BOX_EXPIRY_MS; // closed with Esc or left unanswered: the box is over
  await applyAnswers(env.ctx);
  assert.deepEqual([...answeredYes(store.get(J1)!)!], [], "every offered item is a No");
  assert.equal(store.count(), 0);
});

test("review box for daily and past items: a box never drawn ends at that turn's Stop; its items wait for a later chat, never a No", async () => {
  const env = await makeEnv();
  const c = includeShop(env.ctx);
  const box = boxOf(env.ctx);
  const store = new ReviewWaitingStore(box, env.ctx.paths);
  store.put(waitingOf(J1, env.clock.now, ["Led the schema change."]));
  const deps = { paths: env.ctx.paths, store, now: () => env.clock.now, names: async () => NO_V3_NAMES };
  const tokenFor = (chat: string): string | undefined => /token "([A-Za-z0-9_-]{32})"/.exec(reviewAtPrompt(box, chat, c.key, env.clock.now) ?? "")?.[1];
  const printed = await reviewWaiting(deps, { token: tokenFor("chat-1") });
  assert.match(printed.text, /For the person to review: 1\./, "Claude got the box, and printed it as text instead");
  stop(env, "chat-1");
  assert.deepEqual(openItems(box, env.clock.now), [], "the box ended with the turn");
  await applyAnswers(env.ctx);
  assert.equal((await store.waiting(c.ref, env.clock.now)).length, 1, "the item still waits");
  assert.equal(answeredYes(store.get(J1)!), undefined, "and is no No");
  assert.equal(waitingFor(env.ctx.paths, c.ref, env.clock.now), true, "a later chat gets the note");
  // a chat killed with no Stop: the undrawn box is over at its expiry, and its items still wait
  const killed = await reviewWaiting(deps, { token: tokenFor("chat-2") });
  assert.match(killed.text, /For the person to review: 1\./);
  env.clock.now += BOX_EXPIRY_MS;
  await applyAnswers(env.ctx);
  assert.equal(answeredYes(store.get(J1)!), undefined, "never drawn, so never a No");
  const shown = await reviewWaiting(deps, { token: tokenFor("chat-3") });
  assert.match(shown.text, /For the person to review: 1\./, "a later chat shows it, once");
  assert.equal(draw(env, shown.text, "chat-3"), undefined);
  await applyAnswers(env.ctx);
  assert.deepEqual(await store.waiting(c.ref, env.clock.now), []);
});

test("review box for daily and past items: a box another chat may still draw is not offered twice", async () => {
  const env = await makeEnv();
  const c = includeShop(env.ctx);
  const box = boxOf(env.ctx);
  const store = new ReviewWaitingStore(box, env.ctx.paths);
  store.put(waitingOf(J1, env.clock.now, ["Led the schema change."]));
  const deps = { paths: env.ctx.paths, store, now: () => env.clock.now, names: async () => NO_V3_NAMES };
  const tokenFor = (chat: string): string | undefined => /token "([A-Za-z0-9_-]{32})"/.exec(reviewAtPrompt(box, chat, c.key, env.clock.now) ?? "")?.[1];
  const first = await reviewWaiting(deps, { token: tokenFor("chat-1") });
  assert.doesNotMatch((await reviewWaiting(deps, { token: tokenFor("chat-2") })).text, /For the person to review/, "chat-1 may still draw it");
  assert.equal(draw(env, first.text, "chat-1"), undefined, "chat-1's box stays open and is drawn there");
});

test("review box for daily and past items: a newer box ends the old drawn one; its unanswered items are a No", async () => {
  const env = await makeEnv();
  const c = includeShop(env.ctx);
  const box = boxOf(env.ctx);
  const store = new ReviewWaitingStore(box, env.ctx.paths);
  store.put(waitingOf(J1, env.clock.now, ["Led the schema change."]));
  const deps = { paths: env.ctx.paths, store, now: () => env.clock.now, names: async () => NO_V3_NAMES };
  const token = /token "([A-Za-z0-9_-]{32})"/.exec(reviewAtPrompt(box, "chat-1", c.key, env.clock.now) ?? "")?.[1];
  assert.equal(draw(env, (await reviewWaiting(deps, { token })).text, "chat-1"), undefined);
  store.put(waitingOf(J2, env.clock.now, ["Ran the release."]));
  const again = /token "([A-Za-z0-9_-]{32})"/.exec(reviewAtPrompt(box, "chat-2", c.key, env.clock.now) ?? "")?.[1];
  assert.match((await reviewWaiting(deps, { token: again })).text, /For the person to review: 1\./, "only the new item is offered");
  await applyAnswers(env.ctx);
  assert.deepEqual([...answeredYes(store.get(J1)!)!], [], "the replaced box's item is a No");
  assert.equal(answeredYes(store.get(J2)!), undefined, "the new box may still be answered");
});

test("not_sent: the heartbeat counts the server's refusals per project, with the newest reason", async () => {
  const env = await makeEnv();
  const c = includeShop(env.ctx);
  await saveReady(env.ctx, ready("h1", env.clock.now, boxOf(env.ctx).who, c.ref));
  env.server.failNext = { status: 422, reason: "usage_implausible", index: 0 };
  await send(env.ctx);
  env.clock.now += 60_000;
  await send(env.ctx);
  const refused = env.ctx.spool.items().filter((i) => i.state === "sent" && (i.held || i.signed?.record.kind === "held"));
  assert.equal(refused.length, 1, "the refusal ended as a held entry");
  const runner = new FakeRunner();
  await drainWithHelper(env.ctx, { helper: true, sessionStart: true }, () => wiringWith(runner), noSleep);
  await drainWithHelper(env.ctx, { helper: true, sessionStart: true }, () => wiringWith(runner), noSleep); // the first answer brings the key
  const hb = env.server.heartbeats.at(-1) as { projects?: { not_sent: number; not_sent_reason?: string }[] };
  assert.deepEqual(hb.projects?.map((p) => [p.not_sent, p.not_sent_reason]), [[1, "usage_implausible"]]);
  env.clock.now += 8 * DAY;
  await drainWithHelper(env.ctx, { helper: true, sessionStart: true }, () => wiringWith(runner), noSleep);
  const last = env.server.heartbeats.at(-1) as { projects?: { not_sent: number }[] };
  assert.equal(last.projects?.[0]?.not_sent, 0, "older than 7 days: no longer counted");
});
