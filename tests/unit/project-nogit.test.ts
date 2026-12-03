// Finding the project starts no process in the plain cases (the hook's time, LLD §14) and gives git's own answer; anything
// unusual is still asked of git, and without git it is off.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { projectOf, type Project } from "../../src/project/key.js";

const PATH = process.env["PATH"];
const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-nogit-")));
const git = (cwd: string, ...args: string[]): void => void execFileSync("git", ["-c", "user.name=Sample", "-c", "user.email=s@example.test", "-c", "protocol.file.allow=always", ...args], { cwd, stdio: "ignore", env: { PATH, HOME: dir } });
function noGit(cwd: string): Project | undefined {
  process.env["PATH"] = join(dir, "empty");
  try {
    return projectOf(cwd, join(dir, "home"));
  } finally {
    process.env["PATH"] = PATH;
  }
}
/** A `git` on the PATH that answers nothing would hide a difference: this is git's answer, read the way Owl always did. */
const asGit = (cwd: string): string => realpathSync.native(join(execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, encoding: "utf8", env: { PATH, HOME: dir } }).replace(/\r?\n$/, "")));
function repo(name: string): string {
  const p = join(dir, name);
  mkdirSync(p);
  git(p, "init", "-q");
  git(p, "commit", "-q", "--allow-empty", "-m", "x");
  return p;
}

test("a repository, a folder in it, a linked worktree, a submodule, a separate git folder, a detached head, a plain folder: no git process", () => {
  const a = repo("shop");
  mkdirSync(join(a, "src", "deep"), { recursive: true });
  git(a, "worktree", "add", "-q", join(dir, "wt"));
  git(a, "worktree", "add", "-q", "--detach", join(dir, "wt2"));
  const b = repo("outer");
  git(b, "submodule", "add", "-q", a, "sub");
  git(dir, "init", "-q", "--separate-git-dir", join(dir, "apart.git"), join(dir, "sep"));
  const c = repo("detached");
  git(c, "switch", "-q", "--detach");
  for (const p of [a, join(a, "src", "deep"), join(dir, "wt"), join(dir, "wt2"), b, join(b, "sub"), join(dir, "sep"), c]) {
    const got = noGit(p);
    assert.ok(got, p);
    assert.deepEqual(got, projectOf(p, join(dir, "home")));
    const common = asGit(p);
    assert.equal(got.path, common.endsWith("/.git") ? common.slice(0, -5) : common, p);
  }
  assert.equal(noGit(join(dir, "wt"))?.key, noGit(a)?.key);
  const plain = join(dir, "plain");
  mkdirSync(plain);
  assert.equal(noGit(plain)?.kind, "folder");
});

test("anything unusual is asked of git: without git it is off, with git it is git's answer", () => {
  const odd: Record<string, (p: string) => void> = {
    "no head": (p) => rmSync(join(p, ".git", "HEAD")),
    "bad head": (p) => writeFileSync(join(p, ".git", "HEAD"), "what\n"),
    "no objects": (p) => rmSync(join(p, ".git", "objects"), { recursive: true }),
    "no refs": (p) => rmSync(join(p, ".git", "refs"), { recursive: true }),
    "closed objects": (p) => chmodSync(join(p, ".git", "objects"), 0),
    "a later version": (p) => writeFileSync(join(p, ".git", "config"), "[core]\n\trepositoryformatversion = 7\n"),
    "an extension": (p) => appendFileSync(join(p, ".git", "config"), "[extensions]\n\tunknownThing = true\n"),
    "an include": (p) => appendFileSync(join(p, ".git", "config"), "[include]\n\tpath = other\n"),
    "a linked .git": (p) => {
      execFileSync("mv", [join(p, ".git"), join(p, "real")]);
      symlinkSync(join(p, "real"), join(p, ".git"));
    },
    "a .git file to nowhere": (p) => {
      rmSync(join(p, ".git"), { recursive: true });
      writeFileSync(join(p, ".git"), "gitdir: /nowhere\n");
    },
    "a .git file with other text": (p) => {
      rmSync(join(p, ".git"), { recursive: true });
      writeFileSync(join(p, ".git"), "hello\n");
    },
  };
  for (const [name, change] of Object.entries(odd)) {
    const p = repo(`odd ${name}`);
    change(p);
    assert.equal(noGit(p), undefined, name);
    let common: string | undefined;
    try {
      common = asGit(p);
    } catch {
      common = undefined;
    }
    assert.equal(projectOf(p, join(dir, "home")) !== undefined, common !== undefined, name);
  }
  git(dir, "init", "-q", "--bare", join(dir, "bare.git"));
  assert.equal(noGit(join(dir, "bare.git")), undefined);
  assert.equal(projectOf(join(dir, "bare.git"), join(dir, "home"))?.kind, "git");
  const a = repo("inside");
  assert.equal(noGit(join(a, ".git", "refs")), undefined);
  assert.deepEqual(projectOf(join(a, ".git", "refs"), join(dir, "home")), projectOf(a, join(dir, "home")));
});

test("a `..` after a symlink, in .git or in commondir: git's answer, and off without git", () => {
  const at = join(dir, "dots");
  for (const p of ["w", "x/in", "y/inner/wt"]) mkdirSync(join(at, p), { recursive: true });
  for (const p of ["w/r.git", "x/r.git"]) git(dir, "init", "-q", "--bare", join(at, p));
  symlinkSync(join(at, "x", "in"), join(at, "w", "l"));
  writeFileSync(join(at, "w", ".git"), "gitdir: l/../r.git\n");
  assert.equal(asGit(join(at, "w")), join(at, "x", "r.git"));
  assert.equal(projectOf(join(at, "w"), join(dir, "home"))?.path, join(at, "x", "r.git"));
  assert.equal(noGit(join(at, "w")), undefined);

  // the worktree's own git folder is a symlink to another place, so `../..` is seen from there
  const a = repo("dots-a");
  const b = repo("dots-b");
  git(a, "worktree", "add", "-q", join(dir, "dots-wt"));
  const own = join(a, ".git", "worktrees", "dots-wt");
  mkdirSync(join(b, ".git", "worktrees"), { recursive: true });
  cpSync(own, join(b, ".git", "worktrees", "dots-wt"), { recursive: true });
  rmSync(own, { recursive: true });
  symlinkSync(join(b, ".git", "worktrees", "dots-wt"), own);
  assert.equal(asGit(join(dir, "dots-wt")), join(b, ".git"));
  assert.equal(projectOf(join(dir, "dots-wt"), join(dir, "home"))?.path, b);
  assert.equal(noGit(join(dir, "dots-wt")), undefined);
});
