// What Owl's own process may run (LLD 4e "What Owl's own process may touch"; decision 1044): exactly two git argument
// lists, `remote get-url origin` (project ref) and `rev-parse --git-common-dir` (project key), and no macOS notification.
// The hidden run's tools (Claude's own git log/show/diff/blame behind the run guard) are not Owl's process and are tested in
// tests/unit/run.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { repoRoot } from "../helpers/paths.js";

const files = (dir: string, ext: RegExp): string[] => {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((n) => join(dir, n))
    .filter((f) => ext.test(f) && statSync(f).isFile());
};

const SRC = (): string => join(repoRoot(), "src");
const rel = (f: string): string => f.slice(SRC().length + 1).replaceAll("\\", "/");

test("Owl's own git argv: only 'remote get-url origin' and 'rev-parse --git-common-dir'", () => {
  const src = files(SRC(), /\.ts$/).map((f) => ({ f: rel(f), text: readFileSync(f, "utf8") }));
  // the two argument lists, written out exactly
  const log = src.find((x) => x.f === "git/log.ts")!.text;
  assert.match(log, /export const originArgs = \(project: string\): string\[\] => \["-C", project, "remote", "get-url", "origin"\];/);
  const key = src.find((x) => x.f === "project/key.ts")!.text;
  assert.equal(key.split('execFileSync("git", ["rev-parse", "--git-common-dir"], {').length - 1, 1);
  // the git port is called in one place, with originArgs only
  const calls = src.flatMap((x) => [...x.text.matchAll(/[^A-Za-z_.]git\(([^)]*\)?)/g)].map((m) => `${x.f} ${m[1]}`));
  assert.deepEqual(calls, ["git/log.ts originArgs(project)"]);
  const RUN = new Set(["run/guard.ts", "run/launch.ts"]);
  // no other module that can start a process (node:child_process) or reach the git port builds a git argument list: no
  // history, config or rev-parse word in it outside the run guard and the run argv. (Plain word lists elsewhere, such as the
  // text cleaner's common folder names or a tool's "config" folder, start nothing.)
  const SPAWNS = /from "node:child_process"|from "(?:\.\.?\/)+git\/log\.js"/;
  const spawners = src.filter((y) => SPAWNS.test(y.text)).map((y) => y.f);
  assert.ok(spawners.length >= 5 && spawners.includes("project/key.ts") && spawners.includes("git/log.ts"), spawners.join());
  for (const x of src.filter((y) => SPAWNS.test(y.text) && !RUN.has(y.f) && y.f !== "project/key.ts" && y.f !== "git/log.ts")) {
    assert.doesNotMatch(x.text, /["'`](log|show|blame|config|rev-parse|for-each-ref|shortlog|cat-file|ls-files)["'`]\s*,/, x.f);
    assert.doesNotMatch(x.text, /["'`]--git-dir|["'`]user\.email["'`]/, x.f);
  }
});

test("no macOS notification anywhere: no osascript and no terminal-notifier in what ships", () => {
  const root = repoRoot();
  const shipped = [...files(join(root, "src"), /\.ts$/), ...files(join(root, "hooks"), /./), ...files(join(root, "skills"), /./), ...files(join(root, "prompt"), /./), ...files(join(root, "scripts"), /\.(mjs|js|sh)$/)];
  assert.ok(shipped.length > 50);
  for (const f of shipped) assert.doesNotMatch(readFileSync(f, "utf8"), /osascript|terminal-notifier|display notification/i, f);
});
