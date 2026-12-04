// The one git history command (LLD 4c): argv asserted exactly; own email only, no diff, no body, no other refs.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { logArgs, originUrl, ownCommits, parseLog, realGit, type GitExec } from "../../../src/git/log.js";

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
    ["-C", P, "log", "--author=me@example.test", "--no-merges", "-n", "200", `--since=${FROM}`, `--until=${TO}`, "--format=%aI%x1f%s", "--shortstat"],
  ]);
  assert.deepEqual(list, [{ date: "2026-11-19T10:00:00+05:30", title: "Fix cache", files: 3 }, { date: "2026-11-19T09:00:00+05:30", title: "Docs only", files: 0 }]);
  const flat = calls.flat().join(" ");
  for (const bad of ["-p", "--patch", "--stat ", "%b", "%B", "--all", "--branches", "diff", "show", "--full-diff"]) assert.ok(!flat.includes(bad), bad);
});

test("git: no user.email means no history read at all (never another author's work)", async () => {
  const calls: string[][] = [];
  const list = await ownCommits(async (a) => (calls.push([...a]), a.includes("config") ? "" : "x"), P, FROM, TO);
  assert.deepEqual(list, []);
  assert.equal(calls.length, 1);
});

test("git: an email with a newline is refused", async () => {
  assert.deepEqual(await ownCommits(async (a) => (a.includes("config") ? "a@b\n--all\n" : "x"), P, FROM, TO), []);
});

test("git: a folder that is gone or not git gives an empty list (real git)", async () => {
  assert.deepEqual(await ownCommits(realGit, join(tmpdir(), "owl-gone-folder-xyz"), FROM, TO), []);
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
