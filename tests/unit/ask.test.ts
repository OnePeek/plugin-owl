import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chatAllowed } from "../../src/ask/session.js";
import { openToken, openTokens, takeToken, type AskTicket } from "../../src/ask/token.js";
import { setMode } from "../../src/cli/commands.js";
import type { Ctx } from "../../src/cli/ctx.js";
import { onAsk } from "../../src/hook/ask.js";
import { pathsFor, type Paths } from "../../src/paths.js";
import { allChoices, choiceOf, markChoiceSent, offNames, setChoice, unsentChoices } from "../../src/project/choices.js";
import { projectOf, type Project } from "../../src/project/key.js";
import { ChoicesPage, pageRows } from "../../src/project/page.js";
import { projectQuestion, type BoxQuestion } from "../../src/project/question.js";
import { askDir, Box, readState, writeBinding, writeJsonPrivate, wipeAsk, type Binding } from "../../src/state/store.js";
import { repoRoot } from "../helpers/paths.js";
import { writeState } from "../helpers/state.js";
import { warm } from "../helpers/hourly.js";

const T0 = Date.parse("2026-11-20T10:00:00.000Z");
const HOUR = 3_600_000;
const WHO: Binding = { installId: "install-1", accountId: "account-a", consent: true, consentVersion: "v1" };

interface World {
  dir: string;
  paths: Paths;
  box: Box;
}

function world(): World {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-ask-")));
  const paths = pathsFor(join(dir, "worklog"));
  mkdirSync(paths.root, { recursive: true });
  writeFileSync(paths.vaultFile, "{}");
  writeFileSync(join(paths.root, "running"), ""); // as connect leaves it
  writeBinding(paths, WHO);
  return { dir, paths, box: Box.open(paths)! };
}

const git = (cwd: string, ...args: string[]): void => {
  execFileSync("git", ["-c", "user.name=Sample", "-c", "user.email=sample@example.test", "-c", "init.defaultBranch=trunk", ...args], { cwd, stdio: "ignore", env: { PATH: process.env["PATH"] ?? "", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" } });
};
function repo(path: string): string {
  mkdirSync(path, { recursive: true });
  git(path, "init");
  git(path, "commit", "--allow-empty", "-m", "sample");
  return path;
}
const ev = (name: string, cwd: string, sid = "chat-1", more: object = {}): Record<string, unknown> => ({ hook_event_name: name, session_id: sid, cwd, ...(name === "Stop" ? { stop_hook_active: false } : {}), ...more });
const ctxOf = (o: ReturnType<typeof onAsk>): string | undefined => o?.hookSpecificOutput?.additionalContext ?? (o?.decision === "block" ? o.reason : undefined); // Stop blocks with `reason` (decision 621)
const stop = (w: World, cwd: string, sid = "chat-1", now = T0, more: object = {}): string | undefined => (warm(w.paths, cwd, sid, now), ctxOf(onAsk(ev("Stop", cwd, sid, more), w.paths, true, now)));
const tokenIn = (text: string | undefined): string => /token "([A-Za-z0-9_-]{32})"/.exec(text ?? "")?.[1] ?? "";
const include = (w: World, cwd: string, yes = true): Project => {
  const p = projectOf(cwd)!;
  setChoice(w.box, p, yes, T0 - HOUR);
  return p;
};
const shop = (w: World): string => repo(join(w.dir, "sample-shop"));
const boxEv = (name: string, cwd: string, q: BoxQuestion, answer?: string, call = "call-1", input: object = {}): Record<string, unknown> =>
  ev(name, cwd, "chat-1", { tool_name: "AskUserQuestion", tool_use_id: call, tool_input: { questions: [q], ...input }, ...(answer === undefined ? {} : { tool_response: { questions: [q], answers: { [q.question]: answer } } }) });

// ---- projects

test("test_worktrees_one_project", () => {
  const w = world();
  const main = shop(w);
  git(main, "worktree", "add", join(w.dir, "elsewhere", "tree-two"));
  mkdirSync(join(main, "src"));
  const p = projectOf(main)!;
  assert.deepEqual(projectOf(join(w.dir, "elsewhere", "tree-two")), p);
  assert.deepEqual(projectOf(join(main, "src")), p);
  assert.equal(p.name, "sample-shop");
});

test("test_clone_separate", () => {
  const w = world();
  const main = shop(w);
  git(w.dir, "clone", main, join(w.dir, "copy"));
  include(w, main);
  assert.notEqual(projectOf(join(w.dir, "copy"))!.key, projectOf(main)!.key);
  assert.equal(stop(w, join(w.dir, "copy"), "in-copy"), undefined);
  assert.ok(stop(w, main));
});

test("home, a folder above it, a repository that is home, and unclear folders are off", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-home-")));
  const home = join(dir, "home");
  mkdirSync(join(home, "notes"), { recursive: true });
  assert.equal(projectOf(home, home), undefined);
  assert.equal(projectOf(dir, home), undefined);
  assert.equal(projectOf(join(home, "notes"), home)?.kind, "folder");
  repo(home);
  assert.equal(projectOf(join(home, "notes"), home), undefined);
  for (const bad of ["", "relative", "/does/not/exist"]) assert.equal(projectOf(bad, home), undefined);
  const broken = join(dir, "broken");
  mkdirSync(broken);
  writeFileSync(join(broken, ".git"), "gitdir: /nowhere");
  assert.equal(projectOf(broken, home), undefined, "git failed: off");
});

test("test_parent_child_off_wins", () => {
  const w = world();
  const parent = join(w.dir, "work");
  const off = repo(join(parent, "left-out"));
  const on = repo(join(parent, "kept-in"));
  include(w, parent);
  include(w, off, false);
  assert.equal(stop(w, off, "child"), undefined, "the child is off, whatever the parent is");
  onAsk(ev("UserPromptSubmit", on, "visits-on"), w.paths, true, T0);
  onAsk(ev("UserPromptSubmit", off, "visits-off"), w.paths, true, T0);
  assert.equal(stop(w, parent, "visits-off"), undefined);
  const text = stop(w, parent, "visits-on");
  assert.ok(text?.includes('["left-out"]'));
  assert.deepEqual(takeToken(tokenIn(text), T0, w.paths)?.offNames, ["left-out"]);
  assert.deepEqual(offNames(w.box, { key: projectOf(parent)!.key, folders: [parent] }), ["left-out"]);
  assert.match(projectQuestion(projectOf(parent)!).options[0]!.description, /slip through/);
});

test("test_moved_chat_off", () => {
  const w = world();
  const a = shop(w);
  const b = repo(join(w.dir, "other"));
  include(w, a);
  for (const choice of [undefined, false] as const) {
    if (choice === false) include(w, b, false);
    const sid = `moved-${String(choice)}`;
    onAsk(ev("UserPromptSubmit", b, sid), w.paths, true, T0);
    assert.equal(stop(w, a, sid), undefined);
  }
  onAsk(ev("UserPromptSubmit", "/nowhere/unclear", "lost"), w.paths, true, T0);
  assert.equal(stop(w, a, "lost"), undefined);
  assert.ok(stop(w, a, "stayed"));
});

test("off for this folder (--here) counts for the folder and the chat that visited it", () => {
  const w = world();
  const a = shop(w);
  const b = repo(join(w.dir, "other"));
  include(w, a);
  include(w, b);
  setMode({ paths: w.paths } as Ctx, { line: () => undefined }, "off", b);
  assert.equal(stop(w, b), undefined);
  assert.equal(stop(w, a), undefined);
  assert.ok(stop(w, a, "fresh"));
});

// ---- the project question

test("the question is put once per project and once per chat; the exact Yes includes it", () => {
  const w = world();
  const cwd = shop(w);
  const note = ctxOf(onAsk(ev("SessionStart", cwd), w.paths, true, T0));
  const q = projectQuestion(projectOf(cwd)!);
  assert.ok(note?.includes(JSON.stringify({ questions: [q] })));
  assert.equal(q.question, "Include logging work in sample-shop?");
  assert.equal(onAsk(ev("SessionStart", cwd, "chat-2"), w.paths, true, T0), undefined);
  assert.equal(onAsk(ev("SessionStart", repo(join(w.dir, "other"))), w.paths, true, T0), undefined, "one question a chat");
  onAsk(boxEv("PreToolUse", cwd, q), w.paths, true, T0);
  onAsk(boxEv("PostToolUse", cwd, q, "Yes"), w.paths, true, T0);
  const c = choiceOf(w.box, projectOf(cwd)!.key)!;
  assert.deepEqual([c.included, c.answered], [true, true]);
  assert.deepEqual(unsentChoices(w.box).map((x) => x.ref), [c.ref]);
  setChoice(w.box, c, false, T0 + 1);
  markChoiceSent(w.box, c);
  assert.equal(unsentChoices(w.box).length, 1, "a choice made meanwhile is still reported");
  markChoiceSent(w.box, unsentChoices(w.box)[0]!);
  assert.equal(unsentChoices(w.box).length, 0);
});

test("test_unanswered_is_no", () => {
  const w = world();
  const cwd = shop(w);
  const q = projectQuestion(projectOf(cwd)!);
  assert.equal(stop(w, cwd), undefined, "never asked");
  onAsk(ev("SessionStart", cwd), w.paths, true, T0);
  assert.equal(stop(w, cwd), undefined, "noted");
  onAsk(boxEv("PreToolUse", cwd, q), w.paths, true, T0);
  assert.equal(stop(w, cwd), undefined, "shown, then dismissed");
  assert.deepEqual(allChoices(w.box), []);
  assert.deepEqual(unsentChoices(w.box), []);
  assert.equal(readFileList(w).some((f) => f.includes("times")), false, "no times for a project that is not included");
  const later = onAsk(ev("SessionStart", cwd, "chat-9"), w.paths, true, T0 + 2 * HOUR);
  assert.match(later?.systemMessage ?? "", /\/onepeek-owl:projects/);
  assert.equal(onAsk(ev("SessionStart", cwd, "chat-10"), w.paths, true, T0 + 4 * HOUR), undefined, "one line, once");
});

const readFileList = (w: World): string[] => readdirSync(askDir(w.paths.root), { recursive: true }).map(String);

test("test_forged_answer_ignored", () => {
  const cases: [string, (cwd: string, q: BoxQuestion) => Record<string, unknown>[]][] = [
    ["no box was shown", (c, q) => [boxEv("PostToolUse", c, q, "Yes")]],
    ["another tool call", (c, q) => [boxEv("PreToolUse", c, q), boxEv("PostToolUse", c, q, "Yes", "call-2")]],
    ["answer already in Claude's input", (c, q) => [boxEv("PreToolUse", c, q, undefined, "call-1", { answers: { [q.question]: "Yes" } }), boxEv("PostToolUse", c, q, "Yes")]],
    ["changed question", (c, q) => [boxEv("PreToolUse", c, { ...q, question: "Continue?" }), boxEv("PostToolUse", c, { ...q, question: "Continue?" }, "Yes")]],
    ["changed option text", (c, q) => {
      const x = { ...q, options: [{ label: "Yes", description: "Just continue." }, q.options[1]!] };
      return [boxEv("PreToolUse", c, x), boxEv("PostToolUse", c, x, "Yes")];
    }],
    ["another tool", (c, q) => [{ ...boxEv("PreToolUse", c, q), tool_name: "Bash" }, { ...boxEv("PostToolUse", c, q, "Yes"), tool_name: "Bash" }]],
    ["another chat", (c, q) => [{ ...boxEv("PreToolUse", c, q), session_id: "chat-2" }, { ...boxEv("PostToolUse", c, q, "Yes"), session_id: "chat-2" }]],
    ["no call id", (c, q) => [boxEv("PreToolUse", c, q, undefined, ""), boxEv("PostToolUse", c, q, "Yes", "")]],
    ["answer in words only", (c, q) => [boxEv("PreToolUse", c, q), { ...boxEv("PostToolUse", c, q), tool_response: "The person said Yes" }]],
  ];
  for (const [name, make] of cases) {
    const w = world();
    const cwd = shop(w);
    onAsk(ev("SessionStart", cwd), w.paths, true, T0);
    for (const e of make(cwd, projectQuestion(projectOf(cwd)!))) onAsk(e, w.paths, true, T0);
    assert.deepEqual(allChoices(w.box), [], name);
  }
});

test("test_free_answer_is_no", () => {
  for (const said of ["yes please", "yes", "Sure, go on", "", "Yes, No"]) {
    const w = world();
    const cwd = shop(w);
    const q = projectQuestion(projectOf(cwd)!);
    onAsk(ev("SessionStart", cwd), w.paths, true, T0);
    onAsk(boxEv("PreToolUse", cwd, q), w.paths, true, T0);
    onAsk(boxEv("PostToolUse", cwd, q, said), w.paths, true, T0);
    onAsk(boxEv("PostToolUse", cwd, q, "Yes"), w.paths, true, T0); // the answer is used once
    const c = choiceOf(w.box, projectOf(cwd)!.key)!;
    assert.deepEqual([c.included, c.answered], [false, false], said);
    assert.deepEqual(unsentChoices(w.box), []);
    assert.equal(stop(w, cwd), undefined);
  }
});

test("the choices page: own host, one-time secret, only what was ticked, names escaped", () => {
  const w = world();
  const parent = join(w.dir, "work <b>");
  const child = repo(join(parent, "inner"));
  const rows = pageRows(w.box, parent);
  assert.deepEqual(rows.map((r) => r.kind), ["folder", "git"]);
  const page = new ChoicesPage(w.paths, rows, () => T0);
  const at = `/${page.secret}`;
  assert.equal(page.handle({ method: "GET", path: at, host: "evil.test" }, "127.0.0.1:1").status, 404);
  assert.equal(page.handle({ method: "POST", path: "/guess", host: "127.0.0.1:1", body: "p0=on" }, "127.0.0.1:1").status, 404);
  assert.deepEqual(allChoices(w.box), []);
  const got = page.handle({ method: "GET", path: at, host: "127.0.0.1:1" }, "127.0.0.1:1");
  assert.equal(got.status, 200);
  assert.ok(!got.html.includes("<b>"));
  assert.equal(page.handle({ method: "POST", path: at, host: "127.0.0.1:1", body: "view=0&p0=on" }, "127.0.0.1:1").done, true);
  assert.equal(page.handle({ method: "POST", path: at, host: "127.0.0.1:1", body: "p1=on" }, "127.0.0.1:1").status, 404);
  assert.equal(choiceOf(w.box, projectOf(parent)!.key)?.included, true);
  assert.equal(choiceOf(w.box, projectOf(child)!.key), undefined);
});

// ---- the ask

test("the hourly ask (LLD 4c): never at the session start; one clock hour of this chat; counts from hook events only", () => {
  const w = world();
  const cwd = shop(w);
  include(w, cwd);
  assert.equal(ctxOf(onAsk(ev("SessionStart", cwd, "chat-1", { model: "sample-model-1" }), w.paths, true, T0 - 2 * HOUR)), undefined, "daily and past are background runs");
  const first = takeToken(tokenIn(stop(w, cwd, "chat-1", T0 + 5 * 60_000)), T0, w.paths)!;
  assert.equal(first.source, "hourly");
  assert.deepEqual(first.window, { from: "2026-11-20T10:00:00.000Z", to: "2026-11-20T11:00:00.000Z" });
  assert.deepEqual([first.periodStart, first.periodEnd], ["2026-11-20", "2026-11-20"]);
  assert.equal(first.facts?.model_id, "sample-model-1");
  assert.match(first.sessionRef, /^[0-9a-f-]{36}$/);
  assert.equal(first.projectId, choiceOf(w.box, projectOf(cwd)!.key)!.ref);
  const second = takeToken(tokenIn(stop(w, cwd, "chat-1", T0 + 65 * 60_000)), T0 + HOUR, w.paths)!;
  assert.equal(second.sessionRef, first.sessionRef);
  assert.deepEqual(second.window, { from: "2026-11-20T11:00:00.000Z", to: "2026-11-20T12:00:00.000Z" });
});

test("F10: no answer: the next hour asks again, the newer question replaces the older, a late answer still counts", () => {
  const w = world();
  const cwd = shop(w);
  include(w, cwd);
  const unanswered = tokenIn(stop(w, cwd));
  assert.ok(unanswered);
  assert.equal(ctxOf(onAsk(ev("Stop", cwd, "chat-1", { stop_hook_active: true }), w.paths, true, T0 + 1)), undefined, "the blocked turn ends: no loop");
  assert.equal(stop(w, cwd, "chat-1", T0 + HOUR - 1), undefined, "not within the hour");
  const again = takeToken(tokenIn(stop(w, cwd, "chat-1", T0 + HOUR)), T0 + HOUR, w.paths)!;
  assert.equal(again.source, "hourly");
  assert.equal(takeToken(unanswered, T0 + HOUR, w.paths), null, "the newer question of the project replaced it");
  const late = tokenIn(stop(w, cwd, "chat-1", T0 + 2 * HOUR));
  assert.ok(takeToken(late, T0 + 40 * 24 * HOUR, w.paths), "no expiry: a late answer is taken");
});

async function parallel(w: World, cwd: string, event: string, now: number): Promise<number> {
  const go = join(w.dir, `go-${event}-${now}`);
  const js = join(repoRoot(), "dist", "tests", "helpers", "ask-proc.js");
  const runs = Array.from({ length: 20 }, (_, i) => new Promise<string>((resolve) => {
    const c = spawn(process.execPath, [js, w.paths.root, `p-${i}`, cwd, go, event, String(now)], { stdio: ["ignore", "pipe", "inherit"], env: { PATH: process.env["PATH"] ?? "", HOME: join(w.dir, "nobody") } });
    let out = "";
    c.stdout.on("data", (d) => (out += String(d)));
    c.on("close", () => resolve(out));
  }));
  await new Promise((r) => setTimeout(r, 1500));
  writeFileSync(go, "");
  return (await Promise.all(runs)).filter((o) => o === "asked").length;
}

test("test_stop_once_hour_parallel: 20 chats at once make one ask, and one project question", async () => {
  const w = world();
  const cwd = shop(w);
  assert.equal(await parallel(w, cwd, "SessionStart", T0), 1);
  include(w, cwd);
  const warmAll = (now: number): void => { for (let i = 0; i < 20; i++) warm(w.paths, cwd, `p-${i}`, now); };
  warmAll(T0);
  assert.equal(await parallel(w, cwd, "Stop", T0), 1);
  assert.equal(await parallel(w, cwd, "Stop", T0 + HOUR - 1), 0);
  warmAll(T0 + HOUR);
  assert.equal(await parallel(w, cwd, "Stop", T0 + HOUR), 1);
  assert.equal(openTokens(w.paths), 1);
});

test("test_stop_hook_active_silent", () => {
  const w = world();
  const cwd = shop(w);
  include(w, cwd);
  for (const active of [true, undefined, "false"]) assert.equal(stop(w, cwd, "chat-1", T0, { stop_hook_active: active }), undefined);
  assert.ok(stop(w, cwd), "and the claim was not used up");
});

test("test_headless_silent (own process): no question and no ask, whatever the sign", () => {
  const w = world();
  const cwd = shop(w);
  const root = join(w.dir, ".onepeek", "worklog");
  const paths = pathsFor(root);
  mkdirSync(root, { recursive: true });
  writeFileSync(paths.vaultFile, "{}");
  writeFileSync(join(paths.root, "running"), ""); // as connect leaves it
  writeBinding(paths, WHO);
  // the real hook code in its own process; the helper path does not exist, so no key store is ever opened
  const js = `import { handle } from ${JSON.stringify(join(repoRoot(), "dist/src/hook/enqueue.js"))}; import { pathsFor } from ${JSON.stringify(join(repoRoot(), "dist/src/paths.js"))}; process.stdout.write(handle(process.argv[1], pathsFor(process.argv[2]), "/nonexistent/drain.js") ?? "");`;
  const run = (e: Record<string, unknown>, env: Record<string, string>): string => {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", js, JSON.stringify(e), root], { encoding: "utf8", timeout: 10_000, env: { PATH: process.env["PATH"] ?? "", HOME: w.dir, CLAUDE_CONFIG_DIR: join(w.dir, "cfg"), ...env } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const person = { CLAUDE_CODE_ENTRYPOINT: "cli" };
  const headless: Record<string, string>[] = [{}, { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }, { ...person, CI: "1" }, { ...person, CLAUDE_CODE_SESSION_ATTENDED: "0" }, { ...person, DO_NOT_TRACK: "1" }];
  for (const env of headless) assert.equal(run(ev("PreCompact", cwd, "quiet"), env) + run(ev("UserPromptSubmit", cwd, "quiet"), env), "");
  const box = Box.open(paths)!;
  for (const env of headless) assert.equal(onlyContext(run(ev("SessionStart", cwd, "h-start"), env)), undefined, JSON.stringify(env));
  assert.match(onlyContext(run(ev("SessionStart", cwd), person)) ?? "", /Include logging work in sample-shop/);
  setChoice(box, projectOf(cwd)!, true, T0);
  warm(paths, cwd, "chat-1", Date.now());
  for (const env of headless) assert.equal(run(ev("Stop", cwd), env), "", JSON.stringify(env));
  assert.equal(openTokens(paths), 0);
  assert.match(onlyContext(run(ev("Stop", cwd), person)) ?? "", /save_insight/);
});
const onlyContext = (out: string): string | undefined => {
  if (!out) return undefined;
  const o = JSON.parse(out) as { decision?: string; reason?: string; hookSpecificOutput?: { additionalContext: string } };
  return o.decision === "block" ? o.reason : o.hookSpecificOutput?.additionalContext;
};

// ---- tokens

function opened(w: World, cwd: string, now = T0): string {
  const p = projectOf(cwd)!;
  return openToken({ projectId: choiceOf(w.box, p.key)!.ref, sessionId: "chat-1", sessionRef: "ref", source: "hourly", periodStart: "2026-11-20", periodEnd: "2026-11-20", now, paths: w.paths });
}

test("test_tool_token_once (token half)", () => {
  const w = world();
  const cwd = shop(w);
  include(w, cwd);
  const t = opened(w, cwd);
  const everything = readFileList(w).map((f) => f + (existsSync(join(askDir(w.paths.root), f)) && !readdirSafe(join(askDir(w.paths.root), f)) ? readFileSync(join(askDir(w.paths.root), f), "utf8") : "")).join("\n");
  for (const plain of [t, "chat-1", "sample-shop", w.dir]) assert.ok(!everything.includes(plain), `${plain} is on disk in the clear`);
  for (const bad of ["", "x", `${t}x`, "../../key", t.replace(/^./, (c) => (c === "A" ? "B" : "A"))]) assert.equal(takeToken(bad, T0, w.paths), null);
  const got = takeToken(t, T0, w.paths) as AskTicket;
  assert.deepEqual([got.installId, got.accountId, got.sessionId, got.source], ["install-1", "account-a", "chat-1", "hourly"]);
  assert.equal("expiresAt" in got, false, "no token expiry (decision 621)");
  assert.deepEqual(Object.keys(got).filter((k) => ["key", "rev", "epoch"].includes(k)), [], "nothing internal leaves");
  assert.equal(takeToken(t, T0, w.paths), null);
  const late = opened(w, cwd);
  assert.ok(takeToken(late, T0 + 30 * 24 * 3_600_000, w.paths), "a late answer is taken: no expiry");
  const old = opened(w, cwd);
  const fresh = opened(w, cwd);
  assert.equal(takeToken(old, T0, w.paths), null, "one open token per project");
  assert.ok(takeToken(fresh, T0, w.paths));
});

test("parallel takes of one token: one gets it", async () => {
  const w = world();
  const cwd = shop(w);
  include(w, cwd);
  const t = opened(w, cwd);
  // each child says "r" once loaded, then waits for the go file: all eight race the take together, however slow their start
  const js = `import { takeToken } from ${JSON.stringify(join(repoRoot(), "dist/src/ask/token.js"))}; import { pathsFor } from ${JSON.stringify(join(repoRoot(), "dist/src/paths.js"))}; import { existsSync } from "node:fs"; process.stdout.write("r"); while (!existsSync(process.argv[2])); process.stdout.write(takeToken(process.argv[1], ${T0}, pathsFor(process.argv[3])) ? "1" : "0");`;
  const go = join(w.dir, "go");
  let ready = 0;
  let allReady = (): void => undefined;
  const loaded = new Promise<void>((r) => (allReady = r));
  const runs = Array.from({ length: 8 }, () => new Promise<string>((resolve) => {
    // "--": a token may start with "-", which node would take as its own option
    const c = spawn(process.execPath, ["--input-type=module", "-e", js, "--", t, go, w.paths.root], { stdio: ["ignore", "pipe", "inherit"], env: { PATH: process.env["PATH"] ?? "", HOME: w.dir } });
    let out = "";
    c.stdout.on("data", (d) => {
      out += String(d);
      if (String(d).includes("r") && ++ready === 8) allReady();
    });
    c.on("close", () => {
      if (!out.includes("r") && ++ready === 8) allReady(); // a child that died before loading must not hang the test; its "" fails below
      resolve(out.replace("r", ""));
    });
  }));
  await loaded;
  writeFileSync(go, "");
  const got = await Promise.all(runs);
  assert.ok(got.every((o) => o === "0" || o === "1"), `every child answered: ${JSON.stringify(got)}`);
  assert.equal((await Promise.all(runs)).join("").replace(/0/g, ""), "1");
});

const readdirSafe = (f: string): boolean => {
  try {
    readdirSync(f);
    return true;
  } catch {
    return false;
  }
};

test("test_wrong_account_drops: tokens, choices and claims", () => {
  const w = world();
  const cwd = shop(w);
  const p = include(w, cwd);
  const t = tokenIn(stop(w, cwd));
  const before = readFileList(w);
  assert.ok(["tokens", "choices", "claims", "sessions"].every((d) => before.includes(d)));
  writeBinding(w.paths, { ...WHO, installId: "install-2", accountId: "account-b" });
  assert.deepEqual(readFileList(w).filter((f) => /^(tokens|choices|claims|sessions)/.test(f)), []);
  assert.equal(takeToken(t, T0, w.paths), null);
  assert.equal(choiceOf(Box.open(w.paths)!, p.key), undefined);
  assert.equal(stop(w, cwd), undefined, "the new account starts with every project off");
});

test("a file of another account that stayed or came late is never read", () => {
  const w = world();
  const cwd = shop(w);
  const p = include(w, cwd);
  const t = opened(w, cwd);
  writeJsonPrivate(join(askDir(w.paths.root), "binding.json"), { ...WHO, accountId: "account-b" }); // as if a late hook wrote after the wipe
  assert.equal(choiceOf(Box.open(w.paths)!, p.key), undefined);
  assert.equal(takeToken(t, T0, w.paths), null);
});

test("the same account with a new install keeps its choices, never an open token", () => {
  const w = world();
  const cwd = shop(w);
  include(w, cwd);
  const t = opened(w, cwd);
  writeBinding(w.paths, { ...WHO, installId: "install-2" });
  assert.equal(takeToken(t, T0, w.paths), null);
  assert.equal(choiceOf(Box.open(w.paths)!, projectOf(cwd)!.key)?.included, true);
});

test("consent off, project off and pause delete open tokens, and turning it back on brings none back", () => {
  const flips: Record<string, [(w: World, p: Project) => void, (w: World, p: Project) => void]> = {
    consent: [(w) => writeBinding(w.paths, { ...WHO, consent: false }), (w) => writeBinding(w.paths, WHO)],
    project: [(w, p) => void setChoice(w.box, p, false, T0), (w, p) => void setChoice(w.box, p, true, T0)],
    pause: [(w) => writeState(w.paths.stateFile, { ...readState(w.paths.stateFile), global: "paused" }), (w) => writeState(w.paths.stateFile, { ...readState(w.paths.stateFile), global: "on" })],
  };
  for (const [name, [off, on]] of Object.entries(flips)) {
    const w = world();
    const cwd = shop(w);
    const p = include(w, cwd);
    const t = opened(w, cwd);
    off(w, p);
    assert.equal(openTokens(w.paths), 0, name);
    assert.equal(takeToken(t, T0, w.paths), null, name);
    assert.equal(stop(w, cwd), undefined, name);
    on(w, p);
    assert.equal(takeToken(t, T0, w.paths), null, name);
    assert.ok(stop(w, cwd, "fresh"), name);
  }
});

test("a token written just after the off (a race) is void too", () => {
  const w = world();
  const cwd = shop(w);
  const p = include(w, cwd);
  const t = opened(w, cwd);
  const chosen = choiceOf(w.box, p.key);
  const dir = join(askDir(w.paths.root), "tokens", w.box.name(p.key));
  const [file] = readdirSync(dir);
  const body = readFileSync(join(dir, file!));
  const back = (): void => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, file!), body);
  };
  setChoice(w.box, p, false, T0);
  setChoice(w.box, p, true, T0);
  back();
  assert.equal(takeToken(t, T0, w.paths), null, "off and on again");
  w.box.write(`choices/${w.box.name(p.key)}`, chosen);
  writeState(w.paths.stateFile, { ...readState(w.paths.stateFile), global: "paused" });
  writeState(w.paths.stateFile, { ...readState(w.paths.stateFile), global: "on" });
  back();
  assert.equal(takeToken(t, T0, w.paths), null, "pause and resume");
});

test("a chat that moves into an off folder after the question cannot use its token; server pause and flags neither", () => {
  const w = world();
  const cwd = shop(w);
  include(w, cwd);
  const moved = opened(w, cwd);
  onAsk(ev("UserPromptSubmit", repo(join(w.dir, "other"))), w.paths, true, T0);
  assert.equal(chatAllowed(w.box, "chat-1"), false);
  assert.equal(takeToken(moved, T0, w.paths), null);
  for (const controls of [{ server_state: "paused" }, { blocked: "revoked" }]) {
    const x = world();
    const c = shop(x);
    include(x, c);
    const t = opened(x, c);
    writeJsonPrivate(x.paths.controlsFile, controls);
    assert.equal(takeToken(t, T0, x.paths), null);
    assert.equal(stop(x, c, "fresh"), undefined);
  }
});

test("before sign-in, after disconnect and during one: no file, no question, no token", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-none-")));
  const paths = pathsFor(join(dir, "worklog"));
  const cwd = repo(join(dir, "sample-shop"));
  for (const n of ["SessionStart", "UserPromptSubmit", "Stop"]) assert.equal(onAsk(ev(n, cwd), paths, true, T0), undefined);
  writeState(paths.stateFile, { ...readState(paths.stateFile), global: "paused" });
  assert.deepEqual(readdirSync(paths.root), ["state.json"]);
  for (const marker of ["removingFile", "disconnectedFile"] as const) {
    const w = world();
    const c = shop(w);
    include(w, c);
    const t = opened(w, c);
    writeFileSync(w.paths[marker], "");
    assert.equal(stop(w, c), undefined);
    assert.equal(takeToken(t, T0, w.paths), null);
  }
  const w = world();
  wipeAsk(w.paths);
  assert.equal(existsSync(askDir(w.paths.root)), false);
  rmSync(w.dir, { recursive: true, force: true });
});
