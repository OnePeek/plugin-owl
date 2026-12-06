// The helper wired on the real Owl data folder against the fake OnePeek server: one pass heartbeats with the keyed refs,
// makes the past job, runs it (fake runner), and sends its schema 4 report through the spool Outbox. Invented data.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { readOriginNames } from "../../../src/clean/learned.js";
import { openCtx } from "../../../src/cli/ctx.js";
import { emailSetDir } from "../../../src/ask/email.js";
import { CtxLocal, noGitEmailDir, openHelper, projectRefs, projectRefsDir, type HelperWiring } from "../../../src/helper/ctx.js";
import { Ledger } from "../../../src/jobs/ledger.js";
import { KeyStoreUnavailable, type Exec } from "../../../src/keystore/os.js";
import { markChoiceSent, renameChoice, setChoice } from "../../../src/project/choices.js";
import type { RecordV4 } from "../../../src/record/schema.js";
import { boxOf, includeShop, SHOP } from "../../helpers/draft.js";
import { makeEnv, WEB, type Env } from "../../helpers/env.js";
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
  const helper = openHelper(env.ctx, { git, run: { runner: runner.fn, claude: () => "/usr/local/bin/claude", env: { PATH: "/bin" }, templates: { past: "{{SINCE}}\n{{CHATS}}\n{{ADDRESSES}}\n{{REPORTED}}", daily: "{{SINCE}}\n{{CHATS}}\n{{ADDRESSES}}\n{{REPORTED}}" }, reported: () => [] } });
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

test("test_private_names: the hidden run's declared names and unknown capitalised names drop their items; no name leaves or is kept", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  const runner = new FakeRunner();
  const items = ["Built a search page for products.", "Sped up the marigold importer.", "Migrated Zephyr to the new queue."].map((text) => ({ topic: "highlight", text, ask_user: false }));
  runner.ends.push({ kind: "answer", stdout: JSON.stringify({ type: "result", is_error: false, structured_output: { items, skills: ["Python", "Marigold"], author_unknown: false, private_names: ["marigold", "Priya Raman"] } }) });
  const helper = openHelper(env.ctx, { git, run: { runner: runner.fn, claude: () => "/usr/local/bin/claude", env: { PATH: "/bin" }, templates: { past: "{{SINCE}}\n{{CHATS}}\n{{ADDRESSES}}\n{{REPORTED}}", daily: "{{SINCE}}\n{{CHATS}}\n{{ADDRESSES}}\n{{REPORTED}}" }, reported: () => [] } });
  assert.equal(await helper.pass({ sessionStart: true }), "done");
  const records = env.server.accepted.map((e) => e.record as RecordV4 & { kind: string; count?: number; items?: { text: string }[]; skills?: string[] });
  const past = records.filter((r) => r.schema === "worklog_record.v4" && r.kind === "past");
  assert.deepEqual(past.map((r) => [r.items?.map((i) => i.text), r.skills]), [[["Built a search page for products."], ["Python"]]]);
  assert.deepEqual(records.filter((r) => r.kind === "withheld").map((r) => r.count), [2]);
  const sent = env.server.seen.map((x) => x.body).join("\n");
  for (const name of ["marigold", "Marigold", "Zephyr", "Priya", "private_names"]) assert.ok(!sent.includes(name), name);
});

test("helper ctx: a heartbeat answered 403 install_disconnected ends the pass disconnected", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  env.server.disconnected = true;
  const helper = openHelper(env.ctx, { git, run: { runner: new FakeRunner().fn, claude: () => undefined, env: {}, templates: { past: "", daily: "" }, reported: () => [] } });
  assert.equal(await helper.pass({ sessionStart: true }), "disconnected");
  assert.equal(env.ctx.controls().blocked, "disconnected");
});

const wiring = (runner: FakeRunner["fn"]): HelperWiring => ({ git, run: { runner, claude: () => "/usr/local/bin/claude", env: { PATH: "/bin" }, templates: { past: "{{SINCE}}\n{{CHATS}}\n{{ADDRESSES}}\n{{REPORTED}}", daily: "{{SINCE}}\n{{CHATS}}\n{{ADDRESSES}}\n{{REPORTED}}" }, reported: () => [] } });
const pastSent = (env: Env): number => env.server.accepted.filter((e) => (e.record as RecordV4).kind === "past").length;
const pastState = (env: Env): string | undefined => new Ledger(env.ctx.paths.jobsDir).scan().jobs.find((j) => j.kind === "past")?.state;

test("F1: offline at the heartbeat runs nothing; offline at the send keeps the report queued; back online it goes once", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  env.server.insightInterval = 300; // the local stack's cadence: passes 5 minutes apart
  env.server.heartbeatFail = { status: 503 };
  const runner = new FakeRunner();
  assert.equal(await openHelper(env.ctx, wiring(runner.fn)).pass({ sessionStart: true }), "done");
  assert.equal(runner.calls.length, 0, "without coverage nothing runs");
  assert.equal(pastState(env), "due", "v4 heartbeat order: the past job is written before the heartbeat, and waits");
  env.server.heartbeatFail = undefined;
  const cut: FakeRunner["fn"] = async (...a) => ((env.server.failNext = { status: 0, network: true }), runner.fn(...a)); // the network goes after the run
  env.clock.now += 16 * 60_000;
  assert.equal(await openHelper(env.ctx, wiring(cut)).pass(), "done");
  assert.equal(pastState(env), "queued", "the written report waits, never dropped");
  assert.equal(pastSent(env), 0);
  env.clock.now += 16 * 60_000;
  assert.equal(await openHelper(env.ctx, wiring(runner.fn)).pass(), "done");
  assert.equal(pastSent(env), 1, "sent once when the server is back");
  assert.equal(runner.calls.length, 1, "not run again");
});

test("F13: a locked key store opens nothing, so nothing is signed or sent and no job changes; unlocked, the work goes", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  const root = env.ctx.paths.root;
  const hex = readFileSync(join(root, "master.key"), "utf8");
  writeFileSync(join(root, "keystore.json"), JSON.stringify({ store: "macos-keychain" })); // this install's key lives in the Keychain
  const keychain = (locked: boolean): Exec => async () => (locked ? { ok: false, out: "", code: 51 } : { ok: true, out: hex });
  const open = (locked: boolean) => openCtx({ paths: env.ctx.paths, now: () => env.clock.now, fetchImpl: env.server.fetch, toolHome: env.ctx.toolHome, platform: "darwin", exec: keychain(locked), info: { env: "prod", apiBase: env.server.base, webBase: WEB, pluginVersion: "0.2.0" } });
  const seen = env.server.seen.length;
  await assert.rejects(open(true), KeyStoreUnavailable);
  assert.equal(env.server.seen.length, seen, "no call leaves the device");
  assert.equal(pastState(env), undefined, "the helper never started");
  const ctx = await open(false);
  assert.equal(await openHelper(ctx, wiring(new FakeRunner().fn)).pass({ sessionStart: true }), "done");
  assert.equal(pastSent(env), 1, "unlocked, the past report goes");
});

const UNKNOWN = JSON.stringify({ type: "result", is_error: false, structured_output: { items: [], skills: [], author_unknown: true } });
const runWith = (runner: FakeRunner, g = git): HelperWiring => ({ git: g, run: { runner: runner.fn, claude: () => "/usr/local/bin/claude", env: { PATH: "/bin" }, templates: { past: "{{SINCE}}\n{{CHATS}}\n{{ADDRESSES}}\n{{REPORTED}}", daily: "{{SINCE}}\n{{CHATS}}\n{{ADDRESSES}}\n{{REPORTED}}" }, reported: () => [] } });

test("helper ctx (12-04): notes/project-refs/<choice key> holds only the job ref; it goes when the project is no longer included", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  assert.ok(renameChoice(boxOf(env.ctx), SHOP.key, "Shop", Date.parse("2026-11-20T09:00:00Z")));
  const runner = new FakeRunner();
  runner.ends.push({ kind: "answer", stdout: answer([{ topic: "highlight", text: "Built a search page for products.", ask_user: false }]) });
  await openHelper(env.ctx, runWith(runner)).pass({ sessionStart: true });
  const file = join(projectRefsDir(env.ctx.paths.root), SHOP.key);
  const ref = (env.server.heartbeats[0] as { projects: { project_ref: string }[] }).projects[0]!.project_ref;
  const text = readFileSync(file, "utf8");
  assert.deepEqual(JSON.parse(text), { project_ref: ref }, "the job ref only");
  assert.ok(!text.includes("Shop") && !text.includes(SHOP.path), "no label, no path");
  const job = new Ledger(env.ctx.paths.jobsDir).scan().jobs.find((j) => j.kind === "past");
  assert.equal(job?.project_ref, ref, "the same ref the past job carries");
  setChoice(boxOf(env.ctx), SHOP, false, env.clock.now);
  env.clock.now += 16 * 60_000;
  await openHelper(env.ctx, runWith(runner)).pass();
  assert.equal(existsSync(file), false, "no longer included: the note goes");
});

test("helper ctx (LLD 4e private names): the helper seals the origin's owner and repository per project with the one origin call it already makes; no plain file holds them", async () => {
  const env = await makeEnv();
  includeShop(env.ctx);
  const calls: string[][] = [];
  const g = async (args: readonly string[]): Promise<string | undefined> => {
    if (args.includes("remote")) {
      calls.push([...args]);
      return "git@github.com:brightcart/ledgerwise.git\n";
    }
    return git(args);
  };
  const runner = new FakeRunner();
  runner.ends.push({ kind: "answer", stdout: answer([{ topic: "highlight", text: "Built a search page for products.", ask_user: false }]) });
  await openHelper(env.ctx, runWith(runner, g)).pass({ sessionStart: true });
  assert.deepEqual(readOriginNames(boxOf(env.ctx), SHOP.key), ["brightcart", "ledgerwise"]);
  assert.ok(calls.length > 0);
  for (const c of calls) assert.deepEqual(c, ["-C", SHOP.path, "remote", "get-url", "origin"], "Owl's own origin argv, nothing else");
  // grep ends with 1 when it finds nothing
  const plain = spawnSync("grep", ["-rl", "-e", "brightcart", "-e", "ledgerwise", env.ctx.paths.root], { encoding: "utf8" });
  assert.equal(plain.status, 1, `sealed: the names are in no readable file (${plain.stdout})`);
});

test("helper ctx (LLD 4e): a past run that cannot tell the person's commits leaves notes/no-git-email/<choice key> {since, label}; a picked email runs attempt 2 and the note goes", async () => {
  const env = await makeEnv();
  env.server.insightInterval = 300; // the local stack's cadence: passes 5 minutes apart
  const shop = { ...SHOP, key: "d".repeat(64) }; // a real choice key's form: the attempt note and the email flag need it
  // one choice per folder, as in real use: the env's own SHOP choice (key-shop) goes, or choiceKey() would pick one of the
  // two by the box's random file order and the attempt note could land under key-shop (flaky)
  rmSync(boxOf(env.ctx).path(`choices/${boxOf(env.ctx).name(SHOP.key)}`), { force: true });
  markChoiceSent(boxOf(env.ctx), setChoice(boxOf(env.ctx), shop, true, env.clock.now));
  assert.ok(renameChoice(boxOf(env.ctx), shop.key, "Shop", Date.parse("2026-11-20T09:00:00Z")));
  const notNow = join(env.ctx.paths.root, "notes", "email-not-now");
  mkdirSync(notNow, { recursive: true });
  writeFileSync(join(notNow, "other"), "{}"); // the hook's own Not-now note is not this writer's
  const runner = new FakeRunner();
  runner.ends.push({ kind: "answer", stdout: UNKNOWN });
  await openHelper(env.ctx, runWith(runner)).pass({ sessionStart: true });
  assert.equal(runner.calls.length, 1, "one past run, answered author_unknown");
  assert.equal(pastSent(env), 0, "nothing is sent: the wait stays on the device");
  const note = join(noGitEmailDir(env.ctx.paths.root), shop.key);
  const first = JSON.parse(readFileSync(note, "utf8")) as { since: string; label: string };
  assert.equal(first.label, "Shop");
  assert.ok(!readFileSync(note, "utf8").includes(SHOP.path), "no path in the note");
  const status = JSON.parse(readFileSync(join(env.ctx.paths.helperDir, "status.json"), "utf8")) as { projects: { past_waiting?: string; email_wanted?: boolean }[] };
  assert.deepEqual([status.projects[0]!.past_waiting, status.projects[0]!.email_wanted], ["no_git_email", true]);
  env.clock.now += 16 * 60_000;
  await openHelper(env.ctx, runWith(runner)).pass();
  assert.equal(runner.calls.length, 1, "waiting: no rerun");
  assert.equal((JSON.parse(readFileSync(note, "utf8")) as { since: string }).since, first.since, "since is kept");
  // the hook's PostToolUse after an address was picked: a flag only, never the address
  mkdirSync(emailSetDir(env.ctx.paths.root), { recursive: true });
  writeFileSync(join(emailSetDir(env.ctx.paths.root), shop.key), "{}");
  runner.ends.push({ kind: "answer", stdout: answer([{ topic: "highlight", text: "Built a search page for products.", ask_user: false }]) });
  env.clock.now += 16 * 60_000;
  await openHelper(env.ctx, runWith(runner)).pass();
  assert.equal(runner.calls.length, 2, "attempt 2 runs");
  assert.equal(pastSent(env), 1, "and is sent");
  assert.equal(existsSync(note), false, "the note goes");
  assert.equal(existsSync(join(emailSetDir(env.ctx.paths.root), shop.key)), false, "the flag is used up");
  assert.equal(existsSync(join(notNow, "other")), true, "the hook's Not-now note is left alone");
});
