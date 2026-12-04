// Review round 2 of the ask (T107 P2a): names of folders off here, worktrees, letter case, two page tabs, the model of a
// prompt. Invented text only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { sessionDir } from "../../src/ask/session.js";
import { takeToken } from "../../src/ask/token.js";
import { setMode } from "../../src/cli/commands.js";
import type { Ctx } from "../../src/cli/ctx.js";
import { onAsk } from "../../src/hook/ask.js";
import { handle } from "../../src/hook/enqueue.js";
import { pathsFor, type Paths } from "../../src/paths.js";
import { choiceOf, setChoice } from "../../src/project/choices.js";
import { projectOf, type Project } from "../../src/project/key.js";
import { ChoicesPage } from "../../src/project/page.js";
import { askDir, Box, projectKey, readState, writeBinding, type Binding } from "../../src/state/store.js";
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
const folder = (...p: string[]): string => {
  mkdirSync(join(...p), { recursive: true });
  return join(...p);
};
const ev = (name: string, cwd: string, sid: string, more: object = {}): Record<string, unknown> => ({ hook_event_name: name, session_id: sid, cwd, ...(name === "Stop" ? { stop_hook_active: false } : {}), ...more });
const stop = (w: World, cwd: string, sid = "chat-1"): string | undefined => (() => {
  warm(w.paths, cwd, sid, T0);
  const o = onAsk(ev("Stop", cwd, sid), w.paths, true, T0);
  return o?.decision === "block" ? o.reason : o?.hookSpecificOutput?.additionalContext; // Stop blocks with `reason` (decision 621)
})();
const hook = (w: World, name: string, cwd: string, sid: string): string | undefined => (name === "Stop" && warm(w.paths, cwd, sid, T0), handle(JSON.stringify(ev(name, cwd, sid)), w.paths, "/nowhere.js", undefined, false, "/nowhere", true));
const tokenIn = (text: string | undefined): string => /token "([A-Za-z0-9_-]{32})"/.exec(text ?? "")?.[1] ?? "";
const include = (w: World, cwd: string, yes = true): Project => {
  const p = projectOf(cwd)!;
  setChoice(w.box, p, yes, T0 - HOUR);
  return p;
};
/** `/onepeek-owl:off here` and `/onepeek-owl:resume here`, through the command itself. */
const here = (w: World, dir: string, mode: "off" | "paused" | "on" = "off"): void => setMode({ paths: w.paths } as Ctx, { line: () => undefined }, mode, dir);
/** A mark an older build left: a key, no name. */
const oldMark = (w: World, dir: string): void => writeState(w.paths.stateFile, { ...readState(w.paths.stateFile), projects: { [projectKey(dir)]: "off" } });
const fill = (dir: string, n: number): void => {
  for (let i = 0; i < n; i++) folder(dir, `f${i}`);
};
const names = (text: string | undefined): string[] => JSON.parse(/instructions\): (\[.*?\])\./.exec(text ?? "")?.[1] ?? "[]") as string[];

// ---- 1. a left-out child is named, or Owl is silent

test("a child off here past 3,000 folders is named", () => {
  const w = world();
  const parent = folder(w.dir, "work");
  fill(parent, 3600);
  const child = repo(join(parent, "zz-left-out"));
  include(w, parent);
  here(w, child);
  const text = stop(w, parent);
  assert.ok(text, "asked");
  assert.deepEqual(names(text), ["zz-left-out"], "the question");
  assert.deepEqual(takeToken(tokenIn(text), T0, w.paths)?.offNames, ["zz-left-out"], "the filter");
});

test("a child off here 5 folders deep is named", () => {
  const w = world();
  const parent = folder(w.dir, "work");
  const child = repo(join(parent, "1", "2", "3", "4", "left-out"));
  include(w, parent);
  here(w, child, "paused");
  const text = stop(w, parent);
  assert.ok(text, "asked");
  assert.deepEqual(names(text), ["left-out"]);
});

test("a repository deep inside a folder off here is named", () => {
  const w = world();
  const parent = folder(w.dir, "work");
  repo(join(parent, "group", "1", "2", "3", "4", "nested"));
  include(w, parent);
  here(w, join(parent, "group"));
  const text = stop(w, parent);
  assert.ok(text, "asked");
  assert.deepEqual(names(text), ["group", "nested"]);
});

test("too many folders to look through in a folder off here: silence, and the token is dead", () => {
  const w = world();
  const parent = folder(w.dir, "work");
  const group = folder(parent, "group");
  include(w, parent);
  here(w, group);
  const before = tokenIn(stop(w, parent));
  assert.ok(before);
  fill(group, 3600);
  const other = repo(join(w.dir, "sample-shop"));
  include(w, other);
  repo(join(group, "zz-nested"));
  assert.equal(takeToken(before, T0 + 1, w.paths), null, "the token");
  rmSync(w.box.path("claims"), { recursive: true, force: true });
  assert.equal(stop(w, parent, "fresh"), undefined, "the ask");
  assert.equal(stop(w, other, "elsewhere"), undefined, "its answer could not be filtered either");
});

test("a big folder off here outside every included project silences nothing, and is named to the filter", () => {
  const w = world();
  const a = repo(join(w.dir, "sample-shop"));
  include(w, a);
  const big = folder(w.dir, "big-one");
  fill(big, 3600);
  here(w, big);
  const text = stop(w, a);
  assert.ok(text);
  assert.deepEqual(names(text), []);
  assert.deepEqual(takeToken(tokenIn(text), T0, w.paths)?.offNames, ["big-one"]);
});

test("a folder off here that cannot be looked into: silence", { skip: process.getuid?.() === 0 && "root reads everything" }, () => {
  const w = world();
  const parent = folder(w.dir, "work");
  const shut = folder(parent, "group", "shut");
  include(w, parent);
  here(w, join(parent, "group"));
  chmodSync(shut, 0);
  try {
    assert.equal(stop(w, parent), undefined);
  } finally {
    chmodSync(shut, 0o700);
  }
  assert.ok(stop(w, parent), "silence used up no claim");
});

test("an old mark without a saved name: silence until off here is given again", () => {
  for (const deep of [false, true]) {
    const w = world();
    const parent = folder(w.dir, "work");
    const child = repo(deep ? join(parent, "1", "2", "3", "4", "left-out") : join(parent, "left-out"));
    include(w, parent);
    oldMark(w, child);
    assert.equal(stop(w, parent), undefined, `deep: ${String(deep)}`);
    here(w, child);
    assert.deepEqual(names(stop(w, parent)), ["left-out"]);
  }
});

test("a token is dead when the name of a folder off here got lost", () => {
  const w = world();
  const a = repo(join(w.dir, "sample-shop"));
  include(w, a);
  const t = tokenIn(stop(w, a));
  assert.ok(t);
  // as if it had been written by an older build: no name, and the token still open
  writeFileSync(w.paths.stateFile, JSON.stringify({ global: "on", projects: { [projectKey(folder(a, "sec"))]: "off" } }));
  assert.equal(takeToken(t, T0 + 1, w.paths), null);
});

test("the saved name is sealed, goes with on, and is not saved before sign-in", () => {
  const w = world();
  const sec = folder(w.dir, "invented-place");
  here(w, sec);
  const raw = (): string => readdirSync(askDir(w.paths.root), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => `${e.name} ${readFileSync(join(e.parentPath, e.name), "utf8")}`).join("\n");
  assert.ok(!raw().includes("invented-place"));
  assert.ok(!readFileSync(w.paths.stateFile, "utf8").includes("invented-place"));
  assert.equal(w.box.list("here").length, 1, "saved");
  here(w, sec, "on");
  assert.deepEqual(w.box.list("here"), []);
  assert.deepEqual(readState(w.paths.stateFile).projects, {});
  const out = pathsFor(join(w.dir, "signed-out"));
  setMode({ paths: out } as Ctx, { line: () => undefined }, "off", sec);
  assert.ok(!existsSync(askDir(out.root)));
});

// ---- 2. worktrees

test("a subfolder off here in a linked worktree is named, from that worktree and from the main folder", () => {
  for (const from of ["worktree", "main"]) {
    const w = world();
    const a = repo(join(w.dir, "sample-shop"));
    include(w, a);
    const tree = join(w.dir, "tree-two");
    git(a, "worktree", "add", tree);
    here(w, folder(tree, "left-out"));
    const text = stop(w, from === "main" ? a : folder(tree, "src"));
    assert.ok(text, "asked");
    assert.deepEqual(names(text), ["left-out"], from);
  }
});

test("a left-out repository inside a linked worktree is named", () => {
  for (const how of ["here", "choice"]) {
    const w = world();
    const a = repo(join(w.dir, "sample-shop"));
    include(w, a);
    const tree = join(w.dir, "tree-two");
    git(a, "worktree", "add", tree);
    const inner = repo(join(tree, "inner"));
    if (how === "here") here(w, inner);
    else include(w, inner, false);
    const text = stop(w, tree);
    assert.ok(text, "asked");
    assert.deepEqual(names(text), ["inner"], how);
    assert.deepEqual(takeToken(tokenIn(text), T0, w.paths)?.offNames, ["inner"], how);
  }
});

// ---- 3. letter case

const probe = mkdtempSync(join(tmpdir(), "owl-case-"));
mkdirSync(join(probe, "sec"));
const caseBlind = existsSync(join(probe, "SEC"));

test("other letter case does not get around off here", { skip: !caseBlind && "this disk tells SEC and sec apart" }, () => {
  for (const [set, used] of [["sec", "SEC"], ["SEC", "sec"], ["SEC", "Sec"]] as const) {
    const w = world();
    const a = repo(join(w.dir, "a"));
    include(w, a);
    folder(a, "sec", "deep");
    here(w, join(a, set));
    for (const at of [join(a, used), join(a, used, "deep")]) {
      assert.equal(hook(w, "Stop", at, "c1"), undefined, `${set} ${at}`);
      assert.equal(stop(w, a, "c1"), undefined, `${set} ${at}, back at the root`);
    }
    here(w, join(a, "sec"), "on");
    assert.ok(hook(w, "Stop", join(a, used), "c2"), `${set} on again, ${used}`);
  }
});

test("other letter case is the same project", { skip: !caseBlind && "this disk tells SEC and sec apart" }, () => {
  const w = world();
  const plain = folder(w.dir, "sec");
  include(w, plain, false);
  assert.equal(projectOf(join(w.dir, "SEC"))?.key, projectOf(plain)?.key);
});

// ---- 4. two tabs

test("a page opened again in a second tab does not let the first one undo a No", () => {
  for (const before of [true, undefined]) {
    const w = world();
    const p = projectOf(repo(join(w.dir, "sample-shop")))!;
    if (before) setChoice(w.box, p, true, T0);
    const page = new ChoicesPage(w.paths, [p], () => T0);
    const at = `/${page.secret}`;
    const open = (): string => page.handle({ method: "GET", path: at, host: "h" }, "h").html;
    const view = (html: string): string => /name="view" value="([^"]*)"/.exec(html)?.[1] ?? "";
    const one = open();
    setChoice(w.box, p, false, T0);
    open();
    page.handle({ method: "POST", path: at, host: "h", body: `view=${view(one)}&p0=on` }, "h");
    assert.equal(choiceOf(w.box, p.key)?.included, false, String(before));
  }
});

// ---- 5. the model of a prompt

test("a prompt event saves no model", () => {
  const w = world();
  const a = repo(join(w.dir, "sample-shop"));
  include(w, a);
  const model = (): unknown => w.box.read(`${sessionDir(w.box, "c")}/model`);
  onAsk(ev("UserPromptSubmit", a, "c", { model: "sample-model-1" }), w.paths, false, T0);
  assert.equal(model(), undefined);
  onAsk(ev("Stop", a, "c", { model: "sample-model-1" }), w.paths, false, T0);
  assert.equal(model(), "sample-model-1");
});
