// One background run (LLD 4e): the input is the fixed command alone (data blocks only, never a commit or a file), the past
// and daily prompts, `claude` not found stops (F9), and the run starts with exactly the LLD's argv, env and project folder.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readAnswer } from "../../../src/run/answer.js";
import { buildInput, macAddresses } from "../../../src/run/input.js";
import { runJob, type RunPorts } from "../../../src/run/job.js";
import { runArgs, type Runner, type Spawned } from "../../../src/run/launch.js";
import { INSIGHTS_SCHEMA } from "../../../src/run/schema.js";

const T = { past: "PAST {{CHATS}}|{{ADDRESSES}}|{{REPORTED}}", daily: "DAILY {{SINCE}}|{{CHATS}}|{{ADDRESSES}}|{{REPORTED}}" };
const W = { from: "2026-12-03T00:00:00Z", to: "2026-12-04T00:00:00Z" };
const ok = (o: unknown): string => JSON.stringify({ is_error: false, structured_output: o });
const prompt = (n: string): string => readFileSync(new URL(`../../../../prompt/${n}`, import.meta.url), "utf8");

test("input: the template's data blocks are filled; no data block means none", () => {
  assert.equal(buildInput(T.daily, { window: W, chats: "/h/.claude/projects/-p", addresses: ["a@b", "a@b"], reported: ["Shipped the export\nscreen"] }), "DAILY 2026-12-03|/h/.claude/projects/-p|- a@b|- Shipped the export screen");
  assert.equal(buildInput(T.past, { window: W, chats: "/c", addresses: [], reported: [] }), "PAST /c|none|none");
});

test("input: this Mac's default author addresses are user@host and user@host.local", () => {
  assert.deepEqual(macAddresses("ana", "mac.local"), ["ana@mac", "ana@mac.local"]);
  assert.deepEqual(macAddresses("ana", "mac"), ["ana@mac", "ana@mac.local"]);
  assert.deepEqual(macAddresses("", "mac"), []);
});

test("prompts: past and daily say the fixed command, carry every data block and v1's never-include list", () => {
  const past = prompt("past.v1.txt");
  const daily = prompt("daily.v2.txt");
  assert.match(past, /Look at this project's past work: the person's Claude Code chats for it and its git history\. Give the person's career highlights\./);
  assert.match(daily, /\{\{SINCE\}\}/);
  assert.doesNotMatch(past, /\{\{SINCE\}\}|\{\{COMMITS\}\}|\{\{PERIOD\}\}/);
  for (const t of [past, daily]) {
    for (const k of ["{{CHATS}}", "{{ADDRESSES}}", "{{REPORTED}}", "author_unknown", "user.email"]) assert.ok(t.includes(k), k);
    assert.match(t, /Never include: code, commands, secrets, file paths, repository, branch or host names, commit messages word for word/);
  }
});

test("schema and answer: author_unknown is required and read; absent reads as false", () => {
  assert.deepEqual(INSIGHTS_SCHEMA.required, ["items", "author_unknown"]);
  assert.deepEqual(readAnswer({ kind: "answer", stdout: ok({ items: [], author_unknown: true }) }), { kind: "items", items: [], skills: [], author_unknown: true, private_names: [] });
  assert.deepEqual(readAnswer({ kind: "answer", stdout: ok({ items: [] }) }), { kind: "items", items: [], skills: [], author_unknown: false, private_names: [] });
});

const ports = (o: Partial<RunPorts>): RunPorts => ({ runner: async () => ({ kind: "timeout" }), claude: () => "/bin/claude", env: { PATH: "/bin", HOME: "/h", ONEPEEK_WORKLOG_INTERNAL: "1" }, templates: T, reported: () => [], mac: () => ["me@mac", "me@mac.local"], ...o });

test("run: argv, env and folder are exactly the LLD's; the past input names the chat folder and addresses; beforeRun just before", async () => {
  const seen: Spawned[] = [];
  const inputs: string[] = [];
  let counted = 0;
  const runner: Runner = async (s, input) => {
    seen.push(s);
    inputs.push(input);
    assert.equal(counted, 1);
    return { kind: "answer", stdout: ok({ items: [], skills: [], author_unknown: false }) };
  };
  const p = ports({ runner, addresses: () => ["1+me@users.noreply.github.com"], beforeRun: () => void counted++ });
  const r = await runJob({ kind: "past", project_ref: "r", window: { from: "1970-01-01T00:00:00Z", to: W.to } }, "/w/p", p);
  assert.deepEqual(r, { kind: "items", items: [], skills: [], author_unknown: false, private_names: [] });
  assert.deepEqual(seen, [{ bin: "/bin/claude", args: runArgs("/w/p", p.env), cwd: "/w/p", env: p.env }]);
  assert.equal(inputs[0], "PAST /h/.claude/projects/-w-p|- me@mac\n- me@mac.local\n- 1+me@users.noreply.github.com|none");
});

test("run: F9 not found stops before any run, and nothing is counted", async () => {
  let counted = 0;
  const p = ports({ runner: async () => assert.fail("no run"), claude: () => undefined, beforeRun: () => void counted++ });
  assert.deepEqual(await runJob({ kind: "daily", project_ref: "r", window: W }, "/p", p), { kind: "stop", problem: "claude_not_found" });
  assert.equal(counted, 0);
});

test("run: daily input carries Owl's own hourly copy as already reported; past does not", async () => {
  const inputs: string[] = [];
  const runner: Runner = async (_s, input) => (inputs.push(input), { kind: "timeout" });
  const p = ports({ runner, reported: () => ["Wrote the API docs"] });
  assert.deepEqual(await runJob({ kind: "daily", project_ref: "r", window: W }, "/p", p), { kind: "retry", why: "timeout" });
  assert.deepEqual(await runJob({ kind: "past", project_ref: "r", window: W }, "/p", p), { kind: "retry", why: "timeout" });
  assert.match(inputs[0] as string, /^DAILY 2026-12-03\|[^]*\|- Wrote the API docs$/);
  assert.match(inputs[1] as string, /\|none$/);
});
