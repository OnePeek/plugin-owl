// One background run (LLD 4c): the input cap (20 kB, no line cut), empty input means no run, `claude` not found stops
// (F9), and the run is started with exactly the LLD's argv, the clean env and the project folder.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { GitExec } from "../../../src/git/log.js";
import { buildInput } from "../../../src/run/input.js";
import { runJob } from "../../../src/run/job.js";
import { claudeArgs, type Runner, type Spawned } from "../../../src/run/launch.js";

const T = "Period {{PERIOD}}\nCommits:\n{{COMMITS}}\nAlready reported:\n{{REPORTED}}\n";
const W = { from: "2026-12-03T00:00:00Z", to: "2026-12-04T00:00:00Z" };
const commit = (i: number): { date: string; title: string; files: number } => ({ date: `2026-12-03T10:${String(i % 60).padStart(2, "0")}:00Z`, title: `Change number ${i}`, files: i });

test("input: none without commits and reports; the list is ordered and filled in", () => {
  assert.equal(buildInput(T, { window: W, commits: [], reported: [] }), undefined);
  const s = buildInput(T, { window: W, commits: [commit(2), commit(1)], reported: ["Shipped the export\nscreen"] })!;
  assert.match(s, /- 2026-12-03: Change number 1 \(1 files changed\)\n- 2026-12-03: Change number 2/);
  assert.match(s, /- Shipped the export screen/);
});

test("input: capped at 20 kB by dropping the oldest commits whole, never cutting a line", () => {
  const many = Array.from({ length: 2000 }, (_, i) => ({ ...commit(i), date: new Date(Date.parse(W.from) + i * 1000).toISOString() }));
  const s = buildInput(T, { window: W, commits: many, reported: [] })!;
  assert.ok(Buffer.byteLength(s) <= 20 * 1024);
  assert.match(s, /Change number 1999 /);
  assert.doesNotMatch(s, /Change number 0 /);
});

const git: GitExec = async (args) => (args.includes("config") ? "me@example.test\n" : args.includes("log") ? "2026-12-03T10:00:00+00:00\x1fAdd login form\n 2 files changed\n" : undefined);

test("run: argv, env and folder are exactly the LLD's; beforeRun is called just before", async () => {
  const seen: Spawned[] = [];
  let counted = 0;
  const runner: Runner = async (s, input) => {
    seen.push(s);
    assert.equal(counted, 1);
    assert.match(input, /Add login form/);
    return { kind: "answer", stdout: JSON.stringify({ is_error: false, structured_output: { items: [], skills: [] } }) };
  };
  const env = { PATH: "/bin", ONEPEEK_WORKLOG_INTERNAL: "1" };
  const r = await runJob({ kind: "past", project_ref: "r", window: W }, "/p", { git, runner, claude: () => "/bin/claude", env, template: T, reported: () => [], beforeRun: () => void counted++ });
  assert.deepEqual(r, { kind: "items", items: [], skills: [] });
  assert.deepEqual(seen, [{ bin: "/bin/claude", args: claudeArgs(false), cwd: "/p", env }]);
});

test("run: no input gives empty without looking for claude; F9 not found stops before any run", async () => {
  const runner: Runner = async () => assert.fail("no run");
  const noGit: GitExec = async () => undefined;
  assert.deepEqual(await runJob({ kind: "daily", project_ref: "r", window: W }, "/gone", { git: noGit, runner, claude: () => assert.fail("not looked up"), env: {}, template: T, reported: () => [] }), { kind: "empty" });
  assert.deepEqual(await runJob({ kind: "daily", project_ref: "r", window: W }, "/p", { git, runner, claude: () => undefined, env: {}, template: T, reported: () => [] }), { kind: "stop", problem: "claude_not_found" });
});

test("run: daily input carries Owl's own hourly copy as already reported; past does not", async () => {
  const inputs: string[] = [];
  const runner: Runner = async (_s, input) => (inputs.push(input), { kind: "timeout" });
  const p = { git: (async () => undefined) as GitExec, runner, claude: () => "/c", env: {}, template: T, reported: () => ["Wrote the API docs"] };
  assert.deepEqual(await runJob({ kind: "daily", project_ref: "r", window: W }, "/p", p), { kind: "retry", why: "timeout" });
  assert.deepEqual(await runJob({ kind: "past", project_ref: "r", window: W }, "/p", p), { kind: "empty" });
  assert.equal(inputs.length, 1);
  assert.match(inputs[0] as string, /- Wrote the API docs/);
});
