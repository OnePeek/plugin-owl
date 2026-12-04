// The one git history command (LLD 4c): argv asserted exactly; own email only, no diff, no body, no other refs.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { emailArgs, logArgs, repoArgs, originUrl, ownCommits, parseLog, realGit, type GitExec } from "../../../src/git/log.js";

const P = "/work/shop";
const FROM = "2026-11-19T00:00:00Z";
const TO = "2026-11-20T00:00:00Z";

test("git: the history command is exactly the LLD's, with the person's own email", async () => {
  const calls: string[][] = [];
  const git: GitExec = async (a) => {
    calls.push([...a]);
    return a.includes("config") ? "me@example.test\n" : "2026-11-19T10:00:00+05:30\x1fFix cache\n\n 3 files changed, 10 insertions(+)\n2026-11-19T09:00:00+05:30\x1fDocs only\n";
  };
  const list = await ownCommits(git, P, FROM, TO);
  assert.deepEqual(calls, [
    ["-C", P, "config", "--get", "user.email"],
    ["-C", P, "log", "--fixed-strings", "--author=<me@example.test>", "--no-merges", "-n", "200", `--since=${FROM}`, `--until=${TO}`, "--format=%aI%x1f%s", "--shortstat"],
  ]);
  assert.deepEqual(list, [{ date: "2026-11-19T10:00:00+05:30", title: "Fix cache", files: 3 }, { date: "2026-11-19T09:00:00+05:30", title: "Docs only", files: 0 }]);
  const flat = calls.flat().join(" ");
  for (const bad of ["-p", "--patch", "--stat ", "%b", "%B", "--all", "--branches", "diff", "show", "--full-diff"]) assert.ok(!flat.includes(bad), bad);
});

test("git: no user.email means no history read at all (never another author's work)", async () => {
  const calls: string[][] = [];
  const list = await ownCommits(async (a) => (calls.push([...a]), a.includes("config") ? "" : "x"), P, FROM, TO);
  assert.deepEqual(list, [], "not a work tree here ('x'): empty");
  assert.deepEqual(calls, [emailArgs(P), repoArgs(P)], "the config read and the work-tree read only, never a log");
});

test("git: an email with a newline is refused", async () => {
  assert.deepEqual(await ownCommits(async (a) => (a.includes("config") ? "a@b\n--all\n" : "x"), P, FROM, TO), []);
});

test("git: a folder that is gone or not git gives an empty list (real git)", async () => {
  assert.deepEqual(await ownCommits(realGit, join(tmpdir(), "owl-gone-folder-xyz"), FROM, TO), []);
  // a folder that is there but not git ends empty as before, email or not (only a real repo waits, LLD 4d)
  assert.deepEqual(await ownCommits(realGit, mkdtempSync(join(tmpdir(), "owl-notgit-")), FROM, TO), []);
  assert.equal(await originUrl(realGit, join(tmpdir(), "owl-gone-folder-xyz")), undefined);
});

test("git: the parser caps at 200 and reads files-changed counts", () => {
  const out = Array.from({ length: 205 }, (_, i) => `2026-11-19T10:00:00Z\x1ft${i}\n\n 1 file changed, 1 insertion(+)\n`).join("");
  const list = parseLog(out);
  assert.equal(list.length, 200);
  assert.equal(list[0]!.files, 1);
  assert.deepEqual(logArgs("/p", "e", "a", "b").slice(-2), ["--format=%aI%x1f%s", "--shortstat"]);
});

test("git: only the person's own commits come back, never a look-alike address (real git, regex patternType set)", async () => {
  const repo = mkdtempSync(join(tmpdir(), "owl-authors-"));
  const at = "2026-11-19T10:00:00Z";
  const env = { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
  const g = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "pipe", env });
  g("init", "-q");
  g("config", "user.email", "john@co.com");
  g("config", "user.name", "John");
  g("config", "commit.gpgsign", "false");
  g("config", "grep.patternType", "perl");
  const commit = (who: string, title: string) =>
    g("-c", `user.email=${who}`, "commit", "-q", "--allow-empty", "-m", title);
  commit("john@co.com", "Mine one");
  commit("bigjohn@co.com", "Not mine big");
  commit("john@co.com.au", "Not mine suffix");
  commit("johnXco.com", "Not mine X");
  commit("john@coXcom", "Not mine dot");
  commit("john@co.com", "Mine two");
  const list = await ownCommits(realGit, repo, "2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z");
  assert.ok(Array.isArray(list));
  assert.deepEqual(list.map((c) => c.title), ["Mine two", "Mine one"]);
});

test("git: no user.email in a repo gives no_email, never an empty list or other authors; not a repo gives an empty list (LLD 4d)", async () => {
  const calls: string[][] = [];
  const noEmail = (repo: boolean) => async (args: readonly string[]): Promise<string | undefined> => {
    calls.push([...args]);
    if (args.includes("rev-parse")) return repo ? "true\n" : undefined;
    return args.includes("log") ? "2026-11-19T10:00:00+00:00\x1fSomeone else\n" : undefined;
  };
  assert.deepEqual(await ownCommits(noEmail(true), "/p", "a", "b"), { kind: "no_email" });
  assert.deepEqual(calls, [emailArgs("/p"), repoArgs("/p")], "one config read and one work-tree read, no log");
  assert.deepEqual(await ownCommits(async (a) => (a.includes("rev-parse") ? "true\n" : "two\nlines\n"), "/p", "a", "b"), { kind: "no_email" }, "not one address");
  calls.length = 0;
  assert.deepEqual(await ownCommits(noEmail(false), "/notgit", "a", "b"), [], "not a repo (or gone): empty as before");
  assert.deepEqual(calls, [emailArgs("/notgit"), repoArgs("/notgit")]);
});

test("git: the work-tree read is made only when no email is set", async () => {
  const calls: string[][] = [];
  await ownCommits(async (a) => (calls.push([...a]), a.includes("config") ? "me@example.test\n" : ""), "/p", "a", "b");
  assert.ok(!calls.some((c) => c.includes("rev-parse")));
});

test("git: real repo with no user.email anywhere gives no_email; once set, the commits come", async () => {
  const home = mkdtempSync(join(tmpdir(), "owl-home-"));
  const repo = mkdtempSync(join(tmpdir(), "owl-noemail-"));
  const at = "2026-11-19T10:00:00Z";
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
  const g = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { stdio: "pipe", env });
  g("init", "-q");
  g("-c", "user.email=me@example.test", "-c", "user.name=Me", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "Mine");
  const git = async (args: readonly string[]): Promise<string | undefined> => {
    try {
      return execFileSync("git", [...args], { stdio: "pipe", env }).toString();
    } catch {
      return undefined;
    }
  };
  assert.deepEqual(await ownCommits(git, repo, "2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z"), { kind: "no_email" });
  g("config", "user.email", "me@example.test");
  const list = await ownCommits(git, repo, "2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z");
  assert.ok(Array.isArray(list) && list.map((c) => c.title).join() === "Mine");
});
