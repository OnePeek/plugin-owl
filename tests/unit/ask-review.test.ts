// Review round 1 of the ask (T107 P2a): what a chat visited, off here, a late No, and the off flag. Invented text only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { noteTime, sessionDir } from "../../src/ask/session.js";
import { openTokens, takeToken } from "../../src/ask/token.js";
import { setMode } from "../../src/cli/commands.js";
import type { Ctx } from "../../src/cli/ctx.js";
import { onAsk } from "../../src/hook/ask.js";
import { handle } from "../../src/hook/enqueue.js";
import { pathsFor, type Paths } from "../../src/paths.js";
import { choiceOf, markChoiceSent, offNames, setChoice, unsentChoices } from "../../src/project/choices.js";
import { projectOf, type Project } from "../../src/project/key.js";
import { ChoicesPage } from "../../src/project/page.js";
import { projectQuestion, type BoxQuestion } from "../../src/project/question.js";
import { askDir, Box, readState, writeBinding, type Binding, type Mode } from "../../src/state/store.js";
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

/** Like Claude Code: through the hook's own entry. */
const hook = (w: World, name: string, cwd: string, sid = "chat-1"): string | undefined => handle(JSON.stringify(ev(name, cwd, sid)), w.paths, "/nowhere.js", undefined, false, "/nowhere", true);
const mode = (w: World, global: Mode): void => writeState(w.paths.stateFile, { ...readState(w.paths.stateFile), global });
/** Exactly these are off here, set by the command itself. */
const offHere = (w: World, ...dirs: string[]): void => {
  writeState(w.paths.stateFile, { ...readState(w.paths.stateFile), projects: {} });
  for (const d of dirs) setMode({ paths: w.paths } as Ctx, { line: () => undefined }, "off", d);
};
const folder = (...p: string[]): string => {
  mkdirSync(join(...p), { recursive: true });
  return join(...p);
};
const files = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((n) => !n.endsWith(".tmp")).sort();
/** Every sealed file of the ask folder, opened, as one text. */
const opened = (w: World): string =>
  files(askDir(w.paths.root)).map((n) => `${n} ${JSON.stringify(w.box.read(n) ?? "")}`).join("\n");

// ---- 1. a visit while Owl is quiet

test("a visit to an off project while paused, off or flagged off keeps the chat silent afterwards, and saves no path", () => {
  const flag = (w: World): void => writeFileSync(w.paths.sharedOffFile, "");
  const ways: Record<string, [(w: World) => void, (w: World) => void]> = {
    pause: [(w) => mode(w, "paused"), (w) => mode(w, "on")],
    off: [(w) => mode(w, "off"), (w) => mode(w, "on")],
    flag: [flag, (w) => rmSync(w.paths.sharedOffFile)],
    web: [(w) => writeFileSync(w.paths.controlsFile, '{"server_state":"paused"}'), (w) => rmSync(w.paths.controlsFile)],
  };
  for (const [name, [quiet, loud]] of Object.entries(ways)) {
    for (const event of ["SessionStart", "UserPromptSubmit", "Stop"]) {
      const w = world();
      const a = shop(w);
      const b = repo(join(w.dir, "left-out"));
      include(w, a);
      include(w, b, false);
      const before = opened(w);
      quiet(w);
      assert.equal(hook(w, event, b), undefined);
      const seen = opened(w).split("\n").filter((l) => !before.includes(l)).join("\n");
      assert.ok(!seen.includes("left-out"), `${name} ${event}: ${seen}`);
      hook(w, event, a, "stayed");
      loud(w);
      assert.equal(stop(w, a), undefined, `${name} ${event}`);
      assert.ok(stop(w, a, "stayed"), `${name} ${event}: a chat that stayed in an included project is still asked`);
    }
  }
});

test("a folder visited while paused and turned off only later counts too", () => {
  const w = world();
  const a = shop(w);
  const b = repo(join(w.dir, "other"));
  include(w, a);
  include(w, b);
  mode(w, "paused");
  hook(w, "UserPromptSubmit", b);
  mode(w, "on");
  include(w, b, false);
  assert.equal(stop(w, a), undefined);
  assert.ok(stop(w, a, "fresh"));
});

test("DO_NOT_TRACK saves nothing about a visit", () => {
  const w = world();
  const a = shop(w);
  const before = files(w.paths.root);
  process.env["DO_NOT_TRACK"] = "1";
  try {
    hook(w, "Stop", a);
    onAsk(ev("Stop", a), w.paths, true, T0);
  } finally {
    delete process.env["DO_NOT_TRACK"];
  }
  assert.deepEqual(files(w.paths.root), before);
});

// ---- 2. off here

test("off here in a subfolder covers deeper folders, also after the chat returns to the root", () => {
  const w = world();
  const a = shop(w);
  include(w, a);
  const sec = folder(a, "sec");
  const deep = folder(sec, "deep");
  offHere(w, sec);
  assert.equal(hook(w, "Stop", deep, "in-deep"), undefined);
  assert.equal(stop(w, a, "in-deep"), undefined, "back at the root");
  for (const [sid, at] of [["p-sec", sec], ["p-deep", deep]] as const) {
    hook(w, "UserPromptSubmit", at, sid);
    assert.equal(stop(w, a, sid), undefined, sid);
  }
  const link = join(w.dir, "link");
  symlinkSync(deep, link);
  assert.equal(hook(w, "Stop", link, "by-link"), undefined);
  assert.equal(stop(w, a, "by-link"), undefined, "the real folder counts");
  assert.ok(stop(w, a, "fresh"));
});

test("off here given after the visit counts, and turning it on again lifts it", () => {
  const w = world();
  const a = shop(w);
  include(w, a);
  const deep = folder(a, "sec", "deep");
  onAsk(ev("Stop", deep, "chat-1"), w.paths, false, T0);
  offHere(w, join(a, "sec"));
  assert.equal(stop(w, a), undefined);
  offHere(w);
  assert.ok(stop(w, a));
});

test("off here in a worktree covers its folders, and the chat that was there", () => {
  const w = world();
  const a = shop(w);
  include(w, a);
  const tree = join(w.dir, "tree-two");
  git(a, "worktree", "add", tree);
  const src = folder(tree, "src");
  offHere(w, tree);
  assert.equal(hook(w, "Stop", src), undefined);
  assert.equal(stop(w, a), undefined);
  assert.ok(stop(w, a, "fresh"));
});

test("a child repository set off here in an included parent is in the left-out names", () => {
  const w = world();
  const parent = join(w.dir, "work");
  const child = repo(join(parent, "left-out"));
  repo(join(parent, "group", "nested"));
  repo(join(parent, "kept-in"));
  include(w, parent);
  offHere(w, child, join(parent, "group"));
  const names = ["group", "left-out", "nested"];
  const text = stop(w, parent);
  assert.ok(text?.includes(JSON.stringify(names)), text);
  assert.deepEqual(offNames(w.box, { key: projectOf(parent)!.key, folders: [parent] }), names);
  assert.deepEqual(takeToken(tokenIn(text), T0, w.paths)?.offNames, names);
});

// ---- 3. a prompt event saves no folder path

test("a prompt event saves no folder path, sealed or not, and no name made from one", () => {
  for (const choice of [undefined, true, false]) {
    const w = world();
    const b = repo(join(w.dir, "invented-place"));
    if (choice !== undefined) include(w, b, choice);
    const p = projectOf(b)!;
    const before = new Set(opened(w).split("\n"));
    const said = hook(w, "UserPromptSubmit", b);
    hook(w, "UserPromptSubmit", folder(b, "inner"));
    // an unanswered project gets its question at the next message (decision 621): that note, as at a session start, is the
    // one thing that names the project; nothing else a prompt leaves does
    if (choice === undefined) assert.match(said ?? "", /Include logging work in invented-place/);
    const asks = (l: string): boolean => choice === undefined && /^(asked\/[0-9a-f]+|sessions\/[0-9a-f]+\/question) /.test(l);
    const added = opened(w).split("\n").filter((l) => !before.has(l) && !asks(l)).join("\n");
    for (const bad of ["invented-place", p.key, w.box.name(p.key)]) assert.ok(!added.includes(bad), `${String(choice)}: ${added}`);
    const raw = files(askDir(w.paths.root)).filter((n) => n.endsWith("times")).map((n) => readFileSync(join(askDir(w.paths.root), n), "utf8")).join("");
    assert.doesNotMatch(raw, /\//);
  }
});

test("prompts in two places leave the same files, so the folder cannot be told from them", () => {
  const w = world();
  for (const n of ["one", "two"]) {
    const r = repo(join(w.dir, n));
    include(w, r);
    hook(w, "UserPromptSubmit", r, n);
  }
  const names = (sid: string): string[] => w.box.list(sessionDir(w.box, sid));
  assert.deepEqual(names("one"), names("two"));
});

test("the usual first chat still works: start, prompt, Yes in the box, then the ask", () => {
  const w = world();
  const a = shop(w);
  const q = projectQuestion(projectOf(a)!);
  assert.ok(onAsk(ev("SessionStart", a), w.paths, true, T0));
  hook(w, "UserPromptSubmit", a);
  onAsk(boxEv("PreToolUse", a, q), w.paths, true, T0);
  onAsk(boxEv("PostToolUse", a, q, "Yes"), w.paths, true, T0);
  assert.ok(stop(w, a));
});

test("a folder a prompt was in and that is turned off later keeps the chat silent; off and on again too", () => {
  const w = world();
  const a = shop(w);
  const b = repo(join(w.dir, "other"));
  include(w, a);
  include(w, b, false);
  include(w, b);
  hook(w, "UserPromptSubmit", b);
  offHere(w, b);
  assert.equal(stop(w, a), undefined, "off here");
  offHere(w);
  include(w, b, false);
  assert.equal(stop(w, a), undefined, "left out");
  const x = world();
  const c = shop(x);
  const d = repo(join(x.dir, "other"));
  include(x, c);
  include(x, d);
  offHere(x, d);
  hook(x, "UserPromptSubmit", c); // another folder, noted while d is off
  offHere(x);
  hook(x, "UserPromptSubmit", d);
  offHere(x, d);
  assert.equal(stop(x, c), undefined);
});

// ---- 4. cleanup

test("cleanup forgets no off visit, also of a chat that was quiet for long, and keeps the notes of an active one", () => {
  for (const event of ["UserPromptSubmit", "Stop"]) {
    const w = world();
    const a = shop(w);
    const b = repo(join(w.dir, "other"));
    include(w, a);
    include(w, b, false);
    onAsk(ev(event, b), w.paths, true, T0);
    onAsk(ev(event, b, "other-later"), w.paths, true, T0);
    onAsk(ev("Stop", a, "active"), w.paths, false, T0);
    const now = Date.now();
    noteTime(w.box, "active", now, true);
    const old = (now - 31 * 24 * HOUR) / 1000;
    const dir = (sid: string): string => w.box.path(sessionDir(w.box, sid));
    for (const sid of ["chat-1", "active"]) utimesSync(dir(sid), old, old);
    const notes = w.box.list(sessionDir(w.box, "active"));
    onAsk(ev("SessionStart", a, "another"), w.paths, true, now);
    assert.deepEqual(w.box.list(sessionDir(w.box, "active")), notes);
    // the session start of "another" asked (decision 621), so the next ask is an hour later
    assert.equal(stop(w, a, "chat-1", now + HOUR), undefined, event);
    assert.ok(stop(w, a, "active", now + HOUR));
  }
});

test("cleanup drops the times of a chat that was quiet for 30 days", () => {
  const w = world();
  const a = shop(w);
  include(w, a);
  onAsk(ev("Stop", a), w.paths, false, T0);
  const f = w.box.path(`${sessionDir(w.box, "chat-1")}/times`);
  const now = Date.now();
  const old = (now - 31 * 24 * HOUR) / 1000;
  utimesSync(f, old, old);
  onAsk(ev("SessionStart", a, "another"), w.paths, true, now);
  assert.ok(!w.box.list(sessionDir(w.box, "chat-1")).includes("times"));
});

// ---- 5. a No stays a No

/** Runs `then` once, between a read and the write that follows it. */
function between(box: Box, then: () => void): void {
  const b = box as unknown as { sealed: (rel: string, body: unknown) => string };
  const real = b.sealed.bind(box);
  let hit = false;
  b.sealed = (rel, body) => {
    if (!hit) {
      hit = true;
      then();
    }
    return real(rel, body);
  };
}

test("a No while a choice is being marked as sent stays a No, and is still to be sent", () => {
  const w = world();
  const p = include(w, shop(w));
  const c = choiceOf(w.box, p.key)!;
  between(w.box, () => void setChoice(Box.open(w.paths)!, p, false, T0));
  markChoiceSent(w.box, c);
  assert.equal(choiceOf(w.box, p.key)?.included, false);
  assert.deepEqual(unsentChoices(w.box).map((x) => x.included), [false]);
  markChoiceSent(w.box, choiceOf(w.box, p.key)!);
  assert.deepEqual(unsentChoices(w.box), []);
  setChoice(w.box, p, true, T0);
  assert.equal(unsentChoices(w.box).length, 1);
});

function boxOpen(): { w: World; a: string; p: Project; q: BoxQuestion; say: (answer: string) => void } {
  const w = world();
  const a = shop(w);
  const p = projectOf(a)!;
  const q = projectQuestion(p);
  onAsk(ev("SessionStart", a), w.paths, true, T0);
  onAsk(boxEv("PreToolUse", a, q), w.paths, true, T0);
  return { w, a, p, q, say: (answer) => void onAsk(boxEv("PostToolUse", a, q, answer), w.paths, true, T0) };
}

test("page Yes, then No in the open box, ends as No; page No, then Yes in the box, stays No", () => {
  for (const [page, said] of [[true, "No"], [true, "rather not"], [false, "Yes"], [false, "No"]] as const) {
    const { w, p, say } = boxOpen();
    setChoice(w.box, p, page, T0);
    say(said);
    assert.equal(choiceOf(w.box, p.key)?.included, false, `${String(page)} ${said}`);
    assert.equal(unsentChoices(w.box).length, 1, "the No is reported");
  }
});

test("a page No that lands while the box's Yes is being written stays No", () => {
  const { w, p, q, a } = boxOpen();
  const open = Box.open;
  const racing = Box.open(w.paths)!;
  between(racing, () => void setChoice(w.box, p, false, T0));
  Box.open = () => racing;
  try {
    onAsk(boxEv("PostToolUse", a, q, "Yes"), w.paths, true, T0);
  } finally {
    Box.open = open;
  }
  assert.equal(choiceOf(w.box, p.key)?.included, false);
});

test("a No that came after the page was shown is not undone by saving the page", () => {
  const w = world();
  const p = include(w, shop(w));
  const page = new ChoicesPage(w.paths, [p], () => T0);
  const at = `/${page.secret}`;
  assert.match(page.handle({ method: "GET", path: at, host: "h" }, "h").html, /name="view" value="0"/);
  setChoice(w.box, p, false, T0);
  page.handle({ method: "POST", path: at, host: "h", body: "view=0&p0=on" }, "h");
  assert.equal(choiceOf(w.box, p.key)?.included, false);
});

// ---- also

test("a token is dead after the off flag came and went", () => {
  for (const touch of [(w: World, a: string) => void hook(w, "UserPromptSubmit", a), (w: World) => void takeToken("x".repeat(32), T0, w.paths), (w: World, a: string) => void onAsk(boxEv("PreToolUse", a, projectQuestion(projectOf(a)!)), w.paths, true, T0)]) {
    const w = world();
    const a = shop(w);
    include(w, a);
    const t = tokenIn(stop(w, a));
    assert.ok(t);
    writeFileSync(w.paths.sharedOffFile, "");
    touch(w, a);
    rmSync(w.paths.sharedOffFile);
    assert.equal(takeToken(t, T0 + 1, w.paths), null);
    assert.equal(openTokens(w.paths), 0);
  }
});

test("a broken .git makes the folder unclear, not a plain folder or part of the repository around it", () => {
  const w = world();
  const plain = folder(w.dir, "plain");
  mkdirSync(join(plain, ".git"));
  assert.equal(projectOf(plain), undefined);
  assert.equal(projectOf(folder(plain, "in")), undefined);
  const file = folder(w.dir, "file");
  writeFileSync(join(file, ".git"), "gitdir: /nowhere/at/all\n");
  assert.equal(projectOf(file), undefined);
  const dangling = folder(w.dir, "dangling");
  symlinkSync("/nowhere/at/all", join(dangling, ".git"));
  assert.equal(projectOf(dangling), undefined);
  const a = shop(w);
  const inner = folder(a, "inner");
  mkdirSync(join(inner, ".git"));
  assert.equal(projectOf(inner), undefined);
  assert.equal(projectOf(folder(a, "src"))?.path, a);
  assert.equal(projectOf(folder(w.dir, "really-plain"))?.kind, "folder");
});

test("the choices page does not throw on an address with other letters", () => {
  const w = world();
  const page = new ChoicesPage(w.paths, []);
  assert.equal(page.handle({ method: "GET", path: `/\u00e9${page.secret.slice(1)}`, host: "h" }, "h").status, 404);
});
