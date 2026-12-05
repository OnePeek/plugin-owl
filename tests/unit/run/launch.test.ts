// The background run (LLD 4e): argv asserted exactly (read-only git behind the run guard, no web or Write), clean env with the internal flag (F6),
// and every way a run can end (F5 timeout, F9 known stops, flag error -> update_needed).
import assert from "node:assert/strict";
import { test } from "node:test";
import { readAnswer } from "../../../src/run/answer.js";
import { chatFolder, claudeArgs, findClaude, realRunner, runArgs, runEnv, runSettings, usesApiKey } from "../../../src/run/launch.js";
import { INSIGHTS_SCHEMA } from "../../../src/run/schema.js";

test("run: argv is exactly the LLD 4e command; the run guard is the only setting", () => {
  const s = JSON.stringify(INSIGHTS_SCHEMA);
  const set = runSettings("/p", "/h/.claude/projects/-p", "/bin/node", "/owl/guard.js");
  assert.deepEqual(claudeArgs(false, set), ["-p", "--tools", "Read,Grep,Glob,Bash", "--allowedTools", "Read", "Grep", "Glob", "Bash(git log:*)", "Bash(git show:*)", "Bash(git diff:*)", "Bash(git blame:*)", "--settings", set, "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--model", "haiku", "--json-schema", s, "--output-format", "json"]);
  assert.deepEqual(claudeArgs(true, set).slice(-2), ["--max-budget-usd", "0.05"]);
  const flat = claudeArgs(true, set).join(" ");
  for (const bad of ["WebFetch", "WebSearch", "Write", "Edit", "--mcp-config", "--dangerously", "--max-turns", "--resume", "Bash(*", "Bash(git:*"]) assert.ok(!flat.includes(bad), bad);
  const hook = JSON.parse(set) as { hooks: { PreToolUse: { matcher: string; hooks: { command: string; timeout: number }[] }[] } };
  assert.equal(hook.hooks.PreToolUse[0]!.matcher, "Bash|Read|Grep|Glob");
  assert.equal(hook.hooks.PreToolUse[0]!.hooks[0]!.command, "'/bin/node' '/owl/guard.js' '/p' '/h/.claude/projects/-p'");
  assert.equal(hook.hooks.PreToolUse[0]!.hooks[0]!.timeout, 10);
});

test("run: the chat folder is CLAUDE_CONFIG_DIR's, else ~/.claude's, with the path's other characters as '-'", () => {
  assert.equal(chatFolder("/Users/a/my app.x", {}, "/Users/a"), "/Users/a/.claude/projects/-Users-a-my-app-x");
  assert.equal(chatFolder("/w/p", { CLAUDE_CONFIG_DIR: "/c" }, "/h"), "/c/projects/-w-p");
  assert.deepEqual(runArgs("/w/p", { HOME: "/h" }), claudeArgs(false, runSettings("/w/p", "/h/.claude/projects/-w-p")));
});

test("F6: the run's environment is clean, carries ONEPEEK_WORKLOG_INTERNAL=1 and git's safe settings", () => {
  const env = runEnv({ PATH: "/bin", HOME: "/h", SECRET_TOKEN: "x", CLAUDE_CODE_ENTRYPOINT: "cli", ANTHROPIC_API_KEY: "", GIT_EXTERNAL_DIFF: "sh", GIT_CONFIG_PARAMETERS: "x", GIT_DIR: "/x" });
  assert.deepEqual(env, { PATH: "/bin", HOME: "/h", SHELL: "/bin/sh", GIT_PAGER: "cat", GIT_CONFIG_NOSYSTEM: "1", ONEPEEK_WORKLOG_INTERNAL: "1" });
  assert.equal(usesApiKey(env), false);
});

test("decision 688: the API key joins the run env only when set, and then the spend cap is passed", () => {
  const env = runEnv({ PATH: "/bin", ANTHROPIC_API_KEY: "test-key" });
  assert.deepEqual(env, { PATH: "/bin", ANTHROPIC_API_KEY: "test-key", SHELL: "/bin/sh", GIT_PAGER: "cat", GIT_CONFIG_NOSYSTEM: "1", ONEPEEK_WORKLOG_INTERNAL: "1" });
  assert.equal(usesApiKey(env), true);
  assert.deepEqual(runArgs("/p", env).slice(-2), ["--max-budget-usd", "0.05"]);
});

test("F9: claude found in known folders, else on PATH, else not found", () => {
  assert.equal(findClaude({ PATH: "/x" }, "/h", (p) => p === "/h/.local/bin/claude"), "/h/.local/bin/claude");
  assert.equal(findClaude({ PATH: "/x:/y" }, "/h", (p) => p === "/y/claude"), "/y/claude");
  assert.equal(findClaude({ PATH: "/x" }, "/h", () => false), undefined);
});

const ok = (o: unknown): string => JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "", structured_output: o });

test("answer: structured output is read; caps drop extras, never cut text", () => {
  const items = [...Array.from({ length: 7 }, (_, i) => ({ topic: "highlight", text: `h${i}`, ask_user: false })), { topic: "skill", text: "s", ask_user: true }];
  const r = readAnswer({ kind: "answer", stdout: ok({ items, skills: ["TypeScript", "bad skill!", "TypeScript"] }) });
  assert.equal(r.kind, "items");
  if (r.kind !== "items") return;
  assert.equal(r.items.length, 6);
  assert.deepEqual(r.skills, ["TypeScript"]);
  const viaResult = readAnswer({ kind: "answer", stdout: JSON.stringify({ is_error: false, result: JSON.stringify({ items: [] }) }) });
  assert.deepEqual(viaResult, { kind: "items", items: [], skills: [], author_unknown: false });
});

test("answer: every ending is sorted (F5, F9, update_needed, unparsed)", () => {
  assert.deepEqual(readAnswer({ kind: "timeout" }), { kind: "retry", why: "timeout" });
  assert.deepEqual(readAnswer({ kind: "crash", code: 1, stderr: "error: unknown option '--restricted'", stdout: "" }), { kind: "update_needed" });
  assert.deepEqual(readAnswer({ kind: "answer", stdout: JSON.stringify({ is_error: true, result: "Not logged in · Please run /login" }) }), { kind: "stop", problem: "claude_signed_out" });
  assert.deepEqual(readAnswer({ kind: "answer", stdout: JSON.stringify({ is_error: true, result: "Claude usage limit reached" }) }), { kind: "stop", problem: "claude_usage_limit" });
  assert.deepEqual(readAnswer({ kind: "crash", code: 2, stderr: "boom", stdout: "" }), { kind: "retry", why: "crash" });
  assert.deepEqual(readAnswer({ kind: "answer", stdout: "not json" }), { kind: "retry", why: "unparsed" });
  assert.deepEqual(readAnswer({ kind: "answer", stdout: ok({ items: [{ topic: "nope", text: "x", ask_user: false }] }) }), { kind: "retry", why: "unparsed" });
});

test("F5: a run that hangs is killed at the timeout (real process)", async () => {
  const t = Date.now();
  const end = await realRunner({ bin: process.execPath, args: ["-e", "setTimeout(()=>{}, 60000)"], cwd: process.cwd(), env: runEnv() }, "", 300);
  assert.deepEqual(end, { kind: "timeout" });
  assert.ok(Date.now() - t < 5000);
  const echo = await realRunner({ bin: process.execPath, args: ["-e", "process.stdin.pipe(process.stdout)"], cwd: process.cwd(), env: runEnv() }, "input-on-stdin", 5000);
  assert.deepEqual(echo, { kind: "answer", stdout: "input-on-stdin" });
});
