// Decision 201 and 424: what 0.2.0 wipes and keeps, what it writes before sign-in, and connect under races. Invented data only.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { adapterFor, toolsOn } from "../../src/adapters/index.js";
import { TOOL_IDS } from "../../src/adapters/types.js";
import { connect, uninstall, verify } from "../../src/cli/commands.js";
import { openCtx } from "../../src/cli/ctx.js";
import { send } from "../../src/cli/engine.js";
import { handle } from "../../src/hook/enqueue.js";
import { install } from "../../src/install/index.js";
import { pathsFor } from "../../src/paths.js";
import { RULES_INPUTS, rulesSha256 } from "../../src/rules.js";
import { migrate } from "../../src/state/migrate.js";
import { Spool } from "../../src/spool/index.js";
import { projectKey } from "../../src/state/store.js";
import { addDrafts } from "../helpers/draft.js";
import { connectViaLoopback, fakeBrowser, freePort, makeEnv, NO_OS_STORE, type Env } from "../helpers/env.js";
import { repoRoot } from "../helpers/paths.js";
import { writeState } from "../helpers/state.js";

const MIN = 60_000;
const quiet = { line: (): void => undefined };
const tmp = (): string => mkdtempSync(join(tmpdir(), "owl-p1-"));
const HOOK = join(repoRoot(), "dist", "src", "hook", "enqueue.js");
const DRAIN = join(repoRoot(), "dist", "src", "cli", "drain.js");
const CLI = join(repoRoot(), "dist", "src", "cli", "cli.js");
const event = (name: string): string => JSON.stringify({ hook_event_name: name, session_id: "s-1", cwd: "/work/shop", transcript_path: "/t.jsonl", prompt: "invented" });
const EVENTS = ["SessionStart", "UserPromptSubmit", "Stop", "PreCompact", "SessionEnd"];

/** A folder of stand-ins put first on PATH: the key store keeps its key in a file and logs each new key; no browser opens. */
function standIns(): { bin: string; made: () => number } {
  const dir = tmp();
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const sh = (name: string, body: string): void => {
    writeFileSync(join(bin, name), `#!/bin/sh\nK=${dir}/key; L=${dir}/made\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  sh("security", 'if [ "$1" = -i ]; then sleep 0.3; sed -n "s/.*-w \\([0-9a-f]*\\).*/\\1/p" > $K; echo x >> $L; exit 0; fi\n[ "$1" = find-generic-password ] && [ -f $K ] && { cat $K; exit 0; }\nexit 44');
  sh("secret-tool", 'if [ "$1" = store ]; then sleep 0.3; cat > $K; echo x >> $L; exit 0; fi\n[ "$1" = lookup ] && [ -f $K ] && { cat $K; exit 0; }\nexit 1');
  for (const n of ["open", "xdg-open"]) sh(n, "exit 0");
  return { bin, made: () => (existsSync(join(dir, "made")) ? readFileSync(join(dir, "made"), "utf8").split("\n").filter(Boolean).length : 0) };
}
const procEnv = (home: string, bin: string): Record<string, string> => ({ PATH: `${bin}:${process.env["PATH"] ?? ""}`, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, "cfg"), TMPDIR: home });

/** As 0.1.0 wrote them: the drafts carry no install. */
function asV2(env: Env): void {
  env.ctx.spool.rewrite(env.ctx.spool.events().events.map((e) => {
    if (e.t !== "pending") return e;
    const { install_id: _, ...rest } = e;
    return rest;
  }));
}

test("test_old_queue_wiped: old queues, work files, unsent drafts and the old yes go; also on a computer that never signed in", async () => {
  const env = await makeEnv();
  const p = env.ctx.paths;
  for (const d of [p.queueDir, p.workDir]) {
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "old.jsonl"), "{}\n");
  }
  writeFileSync(p.consentFile, "{}");
  env.ctx.saveControls({ ...env.ctx.controls(), summaries_consent: true } as never);
  await addDrafts(env.ctx, ["old"], { bound: false });
  await env.add("new");
  migrate(p, env.ctx.spool);
  for (const f of [p.queueDir, p.workDir, p.consentFile]) assert.equal(existsSync(f), false, f);
  assert.deepEqual(env.ctx.spool.items().map((i) => i.boundTo), [env.ctx.vault().install!.install_id], "only the new draft is left");
  assert.ok(!("summaries_consent" in env.ctx.controls()));

  const home = tmp();
  const queue = join(home, ".onepeek", "worklog", "queue");
  mkdirSync(queue, { recursive: true });
  writeFileSync(join(queue, "old.jsonl"), "{}\n");
  const s = standIns();
  assert.equal(spawnSync(process.execPath, [DRAIN], { env: procEnv(home, s.bin), timeout: 20_000 }).status, 0);
  assert.equal(existsSync(queue), false);
  assert.equal(s.made(), 0, "no key is made");
});

test("test_receipts_keys_head_kept", async () => {
  const env = await makeEnv();
  await env.add("s1");
  env.clock.now += 11 * MIN;
  await send(env.ctx);
  asV2(env);
  await addDrafts(env.ctx, ["old"], { bound: false });
  const id = env.ctx.vault().install!.install_id;
  const before = { vault: env.ctx.vault(), head: env.ctx.spool.head(id), receipt: env.ctx.spool.items()[0]!.receipt };
  assert.ok(before.receipt && before.head);
  migrate(env.ctx.paths, env.ctx.spool);
  assert.equal(env.ctx.spool.items().length, 1);
  assert.deepEqual({ vault: env.ctx.vault(), head: env.ctx.spool.head(id), receipt: env.ctx.spool.items()[0]!.receipt }, before);
  assert.ok(verify(env.ctx, quiet));
  const raw = readFileSync(env.ctx.paths.spoolFile, "utf8");
  migrate(env.ctx.paths, env.ctx.spool);
  assert.equal(readFileSync(env.ctx.paths.spoolFile, "utf8"), raw, "a second run changes nothing");
});

for (const there of [true, false]) {
  test(`test_lost_receipt_not_reused: the server ${there ? "holds" : "does not hold"} the record whose receipt was lost`, async () => {
    const env = await makeEnv();
    await env.add("s1");
    env.clock.now += 11 * MIN;
    env.server.failNext = there ? { status: 0, afterStore: true } : { status: 0, network: true };
    await send(env.ctx);
    const sent = env.ctx.spool.items()[0]!.signed!.record_hash;
    asV2(env);
    migrate(env.ctx.paths, env.ctx.spool);
    assert.equal(env.ctx.spool.items()[0]!.state, "lost");
    assert.ok(!JSON.stringify(env.ctx.spool.events().events).includes("stale prices"), "no content is kept");
    await env.add("s2");
    env.clock.now += 11 * MIN;
    await send(env.ctx);
    const got = env.server.accepted.map((e) => [e.record.seq, e.record.kind, e.record.reason_code]);
    assert.deepEqual(got, there ? [[1, "insights", undefined], [2, "insights", undefined]] : [[1, "held", "receipt_lost"], [2, "insights", undefined]]);
    if (there) assert.equal(env.server.accepted[0]!.record_hash, sent);
    assert.equal(env.ctx.controls().blocked, undefined);
    assert.ok(verify(env.ctx, quiet));
  });
}

test("test_no_file_before_sign_in: no event writes a file; only starting Connect leaves its marker", () => {
  const home = tmp();
  const s = standIns();
  for (const e of EVENTS) assert.equal(spawnSync(process.execPath, [HOOK], { input: event(e), env: { ...procEnv(home, s.bin), CI: "1" }, timeout: 10_000 }).status, 0);
  assert.deepEqual(readdirSync(home), []);
  const p = pathsFor(join(tmp(), "worklog"));
  for (const e of EVENTS) handle(event(e), p, "/nowhere/drain.js", adapterFor("claude_code"), true);
  const left = existsSync(p.root) ? readdirSync(p.root) : [];
  // starting Connect also leaves its own one-use connect ticket (D2) and the day's one-start mark (LLD 4e J23)
  assert.deepEqual(left.map((n) => n.replace(/^connect-nudge\.\d{4}-\d{2}-\d{2}$/, "connect-nudge.<day>")), ["asked", "connect-nudge.<day>", "typed"]);
});

for (const other of [true, false]) {
  test(`test_wrong_account_drops_drafts: connect again as ${other ? "another" : "the same"} account`, async () => {
    const env = await makeEnv();
    await env.add("s1");
    writeState(env.ctx.paths.stateFile, { global: "on", projects: { abc: "off" }, notice_shown: true });
    if (other) env.server.accountEmail = "other@example.test";
    env.server.installId = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    assert.equal(await connectViaLoopback(env, true, true), true);
    assert.deepEqual(env.ctx.spool.items(), [], "nothing made before is left");
    assert.equal(existsSync(env.ctx.paths.stateFile), !other, "another person's choices go, one's own stay");
    env.clock.now += 11 * MIN;
    assert.equal(await send(env.ctx), "idle");
    assert.equal(env.server.accepted.length, 0);
  });
}

test("test_connecting_delete_race: a disconnect while another process keeps writing in connecting/ ends clean", async () => {
  for (let round = 0; round < 6; round++) {
    const env = await makeEnv();
    const dir = env.ctx.paths.connectingDir;
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 200; i++) writeFileSync(join(dir, `f${i}`), "");
    const writer = spawn(process.execPath, ["-e", `const fs=require("fs"),d=${JSON.stringify(dir)};let n=0;const end=Date.now()+400;process.stdout.write("x");while(Date.now()<end){try{fs.writeFileSync(d+"/q"+n++,"")}catch{}}`], { stdio: ["ignore", "pipe", "ignore"] });
    const closed = new Promise((r) => writer.once("close", r));
    await new Promise((r) => writer.stdout.once("data", r));
    assert.equal(await uninstall(env.ctx, quiet), true);
    assert.equal(existsSync(dir), false);
    await closed;
  }
});

test("test_second_connect_real_reason: the connect that waited says why the open page ended", async () => {
  for (const [answer, why] of [["error=access_denied", /^you cancelled in the browser; to try again, type/], ["code=WRONG", /^sign-in did not finish; to try again, type/]] as const) {
    const env = await makeEnv({ connected: false });
    const port = await freePort();
    let url = "";
    const first = connect(env.ctx, quiet, { port, timeoutMs: 8000, openUrl: (u) => void (url = u) });
    for (let n = 0; n < 200 && !url; n++) await new Promise((r) => setTimeout(r, 20));
    const other = await openCtx({ paths: env.ctx.paths, fetchImpl: env.server.fetch, info: env.ctx.info, ...NO_OS_STORE });
    const lines: string[] = [];
    const second = connect(other, { line: (l) => void lines.push(l) }, { openUrl: () => assert.fail("no second page") });
    for (let n = 0; n < 200 && lines.length === 0; n++) await new Promise((r) => setTimeout(r, 20));
    fakeBrowser(port, (st) => `${answer}&state=${st}`).open(url);
    assert.equal((await first).ok, false);
    const r = await second;
    assert.match(r.ok ? "" : (r.why ?? ""), why);
  }
});

test("test_two_first_connects_one_key: two first connects at once (real processes) make one key and open one page", { skip: process.platform === "win32" }, async () => {
  const home = tmp();
  const s = standIns();
  const runs = [0, 1].map(() => {
    const p = spawn(process.execPath, [CLI, "connect"], { env: procEnv(home, s.bin), stdio: ["ignore", "pipe", "pipe"] });
    const r = { p, out: "" };
    for (const st of [p.stdout, p.stderr]) st.on("data", (b: Buffer) => (r.out += b.toString()));
    return r;
  });
  try {
    for (let n = 0; n < 400 && !runs.some((r) => r.out.includes("already open")); n++) await new Promise((r) => setTimeout(r, 25));
    assert.equal(s.made(), 1, runs.map((r) => r.out).join("|"));
    assert.equal(runs.filter((r) => r.out.includes("already open")).length, 1, runs.map((r) => r.out).join("|"));
  } finally {
    await Promise.all(runs.map(({ p }) => new Promise((r) => (p.exitCode !== null ? r(0) : (p.once("close", r), p.kill("SIGKILL"))))));
  }
});

test("test_version_first_release: a target without package.json is the first release; the three files must still agree", () => {
  const dir = tmp();
  const git = (...a: string[]): void => void execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "core.hooksPath=/dev/null", ...a], { cwd: dir, stdio: "ignore" });
  const check = (...a: string[]) => spawnSync(process.execPath, [join(repoRoot(), "scripts", "check-version.mjs"), "--root", dir, ...a], { encoding: "utf8" });
  git("init", "-q", "-b", "release");
  writeFileSync(join(dir, "README.md"), "first commit, no plug-in yet");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
  git("checkout", "-q", "-b", "dev");
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", version: "0.4.1", type: "module" }));
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ version: "0.4.1", packages: { "": { version: "0.4.1" } } }));
  writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ version: "0.4.1" }));
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "a.ts"), "a");
  git("add", "-A");
  git("commit", "-q", "-m", "plug-in");
  const r = check("--target", "release");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /first release: .* has no package\.json; version 0\.4\.1: ok/);
  writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ version: "0.4.0" }));
  git("commit", "-q", "-am", "disagree");
  const bad = check("--target", "release");
  assert.ok(bad.status === 1 && bad.stderr.includes("plugin.json is 0.4.0"), bad.stderr);
  const unknown = check("--target", "no-such-branch");
  assert.equal(unknown.status, 1, "a target that does not exist still fails");
});

test("test_version_must_rise", () => {
  const dir = tmp();
  const git = (...a: string[]): void => void execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "core.hooksPath=/dev/null", ...a], { cwd: dir, stdio: "ignore" });
  const set = (v: string, o: { plugin?: string; lock?: string } = {}): void => {
    mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x", version: v, type: "module" }));
    writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ version: o.lock ?? v, packages: { "": { version: o.lock ?? v } } }));
    writeFileSync(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ version: o.plugin ?? v }));
  };
  const commit = (): void => (git("add", "-A"), git("commit", "-q", "--allow-empty", "-m", "x"));
  const check = (...a: string[]) => spawnSync(process.execPath, [join(repoRoot(), "scripts", "check-version.mjs"), "--root", dir, ...a], { encoding: "utf8" });
  const passes = (): boolean => check("--target", "dev").status === 0;
  git("init", "-q", "-b", "dev");
  set("0.1.0");
  commit();
  git("checkout", "-q", "-b", "work");
  writeFileSync(join(dir, "notes.txt"), "not shipped");
  commit();
  assert.equal(passes(), true, "nothing shipped changed");
  for (const f of ["src/a.ts", "hooks/hooks.json", "skills/s/SKILL.md", "prompt/p.txt", ".mcp.json"]) {
    git("checkout", "-q", "-B", "work", "dev");
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), "x");
    commit();
    const r = check("--target", "dev");
    assert.ok(r.status === 1 && r.stderr.includes(f), `${f}: ${r.stderr}`);
  }
  set("0.2.0", { plugin: "0.1.0" });
  commit();
  assert.equal(passes(), false, "plugin.json must match");
  set("0.2.0", { lock: "0.1.0" });
  commit();
  assert.equal(passes(), false, "the lock file must match");
  set("0.0.9");
  commit();
  assert.equal(passes(), false, "never down");
  set("0.10.0");
  commit();
  assert.equal(passes(), true);
  assert.equal(check().status, 1, "no tag and no target: nothing to compare with");
  // with a release tag the tag is the base, not the branch
  git("tag", "v0.10.0");
  writeFileSync(join(dir, "src2.txt"), "");
  commit();
  assert.equal(check().status, 0);
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "src", "b.ts"), "b");
  commit();
  assert.equal(passes(), false, "shipped change after the tag");
});

test("test_rules_hash_each_input: any change to any input changes it; the version and build-info do not", () => {
  const dir = tmp();
  const files: Record<string, string> = { hooks: "hooks/hooks.json", skills: "skills/a/SKILL.md", prompt: "prompt/q.txt", ".mcp.json": ".mcp.json", "dist/src/mcp": "dist/src/mcp/server.js", "dist/src/insight/form.js": "dist/src/insight/form.js", "dist/src/insight/types.js": "dist/src/insight/types.js", "dist/src/run/schema.js": "dist/src/run/schema.js" };
  assert.deepEqual(Object.keys(files).sort(), [...RULES_INPUTS].sort());
  const put = (f: string, t: string): void => {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), t);
  };
  const seen = new Set<string>([rulesSha256(dir)]);
  for (const f of Object.values(files)) for (const t of ["one", "two"]) {
    put(f, t);
    seen.add(rulesSha256(dir));
  }
  put("skills/b/SKILL.md", "new");
  seen.add(rulesSha256(dir));
  assert.equal(seen.size, 18, "each change gives a new hash");
  const now = rulesSha256(dir);
  put("package.json", "{}");
  put("dist/build-info.json", "{}");
  put("dist/src/cli/cli.js", "x");
  assert.equal(rulesSha256(dir), now);
  cpSync(dir, join(dir, "..", "owl-p1-copy"), { recursive: true });
  assert.equal(rulesSha256(join(dir, "..", "owl-p1-copy")), now, "the folder's place does not matter");
  assert.equal(execFileSync(process.execPath, [join(repoRoot(), "scripts", "rules-hash.mjs")], { encoding: "utf8" }).trim(), rulesSha256(repoRoot()), "the script gives the same hash");
});

test("test_other_tools_off: only Claude Code can be connected; the others do nothing and write nothing", () => {
  assert.deepEqual(toolsOn(), ["claude_code"]);
  const s = standIns();
  for (const tool of TOOL_IDS.filter((t) => t !== "claude_code")) {
    const p = pathsFor(join(tmp(), "worklog"));
    for (const e of [...EVENTS, "sessionStart", "stop"]) assert.equal(handle(event(e), p, "/nowhere/drain.js", adapterFor(tool), true), undefined);
    assert.equal(existsSync(p.root), false);
    const home = tmp();
    for (const d of [".codex", ".cursor", ".copilot", ".gemini"]) mkdirSync(join(home, d));
    assert.deepEqual(install({ env: { HOME: home }, listFile: join(home, "list.json"), command: () => ({ sh: "x", ps: "x" }), only: tool, out: () => undefined }), []);
    const r = spawnSync(process.execPath, [CLI, "connect", `--tool=${tool}`], { env: procEnv(home, s.bin), encoding: "utf8", timeout: 20_000 });
    assert.notEqual(r.status, 0, tool);
    assert.equal(existsSync(join(home, ".onepeek")), false, tool);
  }
  assert.equal(s.made(), 0);
});

/** A 0.1.0 record that was signed and not sent, with a half-written line after it (or in place of the line at `at`). */
async function damaged(at?: number): Promise<Env> {
  const env = await makeEnv();
  await env.add("s0");
  env.clock.now += 11 * MIN;
  await send(env.ctx);
  await env.add("s1");
  env.clock.now += 11 * MIN;
  env.server.failNext = { status: 0, network: true };
  await send(env.ctx);
  asV2(env);
  await addDrafts(env.ctx, ["old"], { bound: false });
  const f = env.ctx.paths.spoolFile;
  const lines = readFileSync(f, "utf8").split("\n").filter(Boolean);
  if (at === undefined) writeFileSync(f, [...lines, lines[0]!.slice(0, 30)].join("\n"));
  else writeFileSync(f, lines.map((l, i) => (i === at ? l.slice(0, 30) : l)).join("\n") + "\n");
  env.clock.now += 11 * MIN;
  return env;
}

test("test_damaged_spool_still_wiped: nothing signed before the update is sent again; receipts, sign-in and chain head stay", async () => {
  const env = await damaged();
  const id = env.ctx.vault().install!.install_id;
  const vault = env.ctx.vault();
  const receipt = env.ctx.spool.items()[0]!.receipt;
  migrate(env.ctx.paths, env.ctx.spool);
  assert.deepEqual(env.ctx.spool.items().map((i) => i.state), ["sent", "lost"], "the unsent drafts are gone");
  assert.deepEqual([env.ctx.vault(), env.ctx.spool.items()[0]!.receipt, env.ctx.spool.head(id)?.seq], [vault, receipt, 1]);
  const raw = readFileSync(env.ctx.paths.spoolFile, "utf8");
  migrate(env.ctx.paths, env.ctx.spool);
  assert.equal(readFileSync(env.ctx.paths.spoolFile, "utf8"), raw, "a second run changes nothing");
  await send(env.ctx);
  await env.add("s2");
  env.clock.now += 11 * MIN;
  await send(env.ctx);
  assert.deepEqual(env.server.accepted.map((e) => [e.record.seq, e.record.kind]), [[1, "insights"], [2, "held"], [3, "insights"]]);
  const said: string[] = [];
  assert.equal(verify(env.ctx, { line: (l) => void said.push(l) }), false, "the damage is still reported");
  assert.match(said[0]!, /failed to open/);
});

// lines: 0 to 2 the sent record (draft, signed, receipt), 3 and 4 the unsent one (draft, signed), 5 an unsent draft
for (const at of [0, 1, 2, 3, 4, 5])
  test(`test_damaged_line_${at}: no old text is sent, and the chain head stays`, async () => {
    const env = await damaged(at);
    migrate(env.ctx.paths, env.ctx.spool);
    const before = env.server.accepted.length;
    for (let n = 0; n < 2; n++) await send(env.ctx);
    await env.add("s2");
    env.clock.now += 11 * MIN;
    await send(env.ctx);
    assert.equal(env.ctx.controls().blocked, undefined);
    assert.deepEqual(env.server.accepted.slice(before).map((e) => e.record.kind), at === 2 || at === 4 ? ["insights"] : ["held", "insights"]);
    assert.equal(env.ctx.spool.items().filter((i) => i.receipt).length, at === 2 ? 1 : at === 4 ? 2 : 3);
  });

test("test_old_signed_never_resent: one written by an open 0.1.0 session after the wipe is not sent either", async () => {
  const env = await damaged();
  await send(env.ctx); // no migrate in between
  assert.deepEqual(env.server.accepted.map((e) => e.record.kind), ["insights", "held"]);
});

test("test_damaged_spool_other_account: the first person's draft goes with a damaged line too", async () => {
  const env = await makeEnv();
  await env.add("s1");
  const f = env.ctx.paths.spoolFile;
  writeFileSync(f, readFileSync(f, "utf8") + "half");
  env.server.accountEmail = "other@example.test";
  env.server.installId = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  assert.equal(await connectViaLoopback(env, true, true), true);
  assert.deepEqual(env.ctx.spool.items(), []);
  assert.ok(!JSON.stringify(env.ctx.spool.events().events).includes("stale prices"));
});

test("test_half_line_append: an entry added after a half-written line can be read", async () => {
  const env = await makeEnv();
  await env.add("s1");
  const f = env.ctx.paths.spoolFile;
  writeFileSync(f, readFileSync(f, "utf8") + "half");
  await env.add("s2");
  assert.equal(env.ctx.spool.items().length, 2);
});

test("test_unnamed_account_choices: an old sign-in without an email does not hand its project choices on", async () => {
  const env = await makeEnv();
  const { account_email: _, ...unnamed } = env.ctx.vault();
  env.ctx.saveVault(unnamed);
  writeState(env.ctx.paths.stateFile, { global: "on", projects: { abc: "off" }, notice_shown: true });
  assert.equal(await connectViaLoopback(env, true, true), true);
  assert.equal(existsSync(env.ctx.paths.stateFile), false);
});

test("test_commands_before_sign_in: no key, no file, and the person is told", () => {
  const s = standIns();
  for (const args of [["status"], ["pause"], ["pause", "--here"], ["off"], ["resume"], ["on"], ["verify"], ["nonsense"]]) {
    const home = tmp();
    const r = spawnSync(process.execPath, [CLI, ...args], { env: procEnv(home, s.bin), encoding: "utf8", timeout: 20_000 });
    assert.deepEqual(readdirSync(home), [], args.join(" "));
    if (args[0] !== "nonsense") assert.match(r.stdout, /^Not connected/, args.join(" "));
    assert.equal(r.status, { status: 0, verify: 0, nonsense: 2 }[args[0]!] ?? 1, args.join(" "));
  }
  assert.equal(s.made(), 0);
});

for (const how of ["paused", "off", "flag", "project"] as const)
  test(`test_old_queue_wiped_while_${how}: the first run wipes, records nothing and sends nothing`, async () => {
    const s = standIns();
    const home = tmp();
    const p = pathsFor(join(home, ".onepeek", "worklog"));
    mkdirSync(p.queueDir, { recursive: true });
    writeFileSync(join(p.queueDir, "old.jsonl"), "{}\n");
    if (how === "flag") writeFileSync(join(p.root, "off"), "");
    else if (how === "project") {
      // one project's choice, for the folder in `event`
      writeState(p.stateFile, { global: "on", projects: { [projectKey("/work/shop")]: "paused" }, notice_shown: true });
    } else writeState(p.stateFile, { global: how, projects: {}, notice_shown: true });
    const left = readdirSync(p.root).filter((n) => n !== "queue");
    assert.equal(spawnSync(process.execPath, [HOOK], { input: event("SessionStart"), env: procEnv(home, s.bin), timeout: 10_000 }).status, 0);
    for (let n = 0; n < 200 && (existsSync(p.queueDir) || existsSync(p.lockFile)); n++) await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(readdirSync(p.root), left);
    assert.equal(s.made(), 0);
  });

test("test_wipe_only_run: a connected, paused install loses its old drafts and sends nothing", async () => {
  // the real helper with --wipe-only; a due draft of this install stays where it is
  const s = standIns();
  const env = await damaged();
  await env.add("mine");
  const home = tmp();
  const root = join(home, ".onepeek", "worklog");
  cpSync(env.ctx.paths.root, root, { recursive: true });
  // the test install's key is in a user-only file on Linux rules; the recorded store works on macOS and Linux
  const p = pathsFor(root);
  mkdirSync(p.queueDir);
  const r = spawnSync(process.execPath, [DRAIN, "--wipe-only"], { env: procEnv(home, s.bin), timeout: 20_000 });
  assert.equal(r.status, 0);
  assert.equal(existsSync(p.queueDir), false);
  const items = new Spool(p.spoolFile, env.ctx.master).items();
  assert.deepEqual(items.map((i) => i.state), ["sent", "lost", "pending"]);
  assert.deepEqual(JSON.parse(readFileSync(p.controlsFile, "utf8")), env.ctx.controls(), "no send was tried");
});
