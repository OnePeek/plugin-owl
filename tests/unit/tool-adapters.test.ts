// Decision 196, spec 9.2, LLD AIP-J2 to J5: the Codex, GitHub Copilot CLI and Antigravity adapters. These logs are built
// from each tool's DOCUMENTED examples, not recorded real sessions: the adapters say so (`testedOnRealLogs: false`) until a
// real log of a pinned version replaces each fixture.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { antigravity } from "../../src/adapters/antigravity/index.js";
import { codex, exitCodeOf } from "../../src/adapters/codex/index.js";
import { copilotCli } from "../../src/adapters/copilot_cli/index.js";
import { adapterFor, shippedTools } from "../../src/adapters/index.js";
import type { Adapter } from "../../src/adapters/types.js";
import { openCtx } from "../../src/cli/ctx.js";
import { pathsFor } from "../../src/paths.js";
import { buildSession, type BuildMeta } from "../../src/record/build.js";
import { validateRecord } from "../../src/record/schema.js";
import type { Usage } from "../../src/usage/types.js";
import { sampleTranscript } from "../helpers/sample.js";

const jsonl = (rows: unknown[]): string => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const SID = "019add38-07f3-7e93-ae71-3e0095eb0315";

function usageOf(a: Adapter, raw: string): Usage {
  const r = a.parse(raw);
  assert.ok(r.ok, "parsed");
  assert.ok(r.parsed.usage, "has usage");
  return r.parsed.usage;
}

/** The record the core builds from this usage passes the device-side schema check (AIP-J3). */
function assertSendable(a: Adapter, usage: Usage): void {
  const meta: BuildMeta = { tool: a.id, env: "prod", install_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", seq: 1, prev_hash: "0".repeat(64), created_at_device: "2026-12-02T10:00:00.000Z", key_store: "software", plugin_version: "0.1.0", plugin_build_sha256: "a".repeat(64), prompt_sha256: "b".repeat(64), tool_version: "unknown" };
  assert.deepEqual(validateRecord(buildSession(meta, "11111111-2222-4333-8444-555555555555", usage, [], undefined)), []);
}

const at = (s: number): string => new Date(Date.UTC(2026, 11, 2, 10, 0, s)).toISOString();

const codexLog = jsonl([
  { timestamp: at(0), type: "session_meta", payload: { id: SID, timestamp: at(0), cwd: "/w", originator: "codex_cli_rs", cli_version: "0.63.0", source: "cli", model_provider: "openai" } },
  { timestamp: at(1), type: "turn_context", payload: { cwd: "/w", approval_policy: "on-request", model: "gpt-5.1-codex", effort: "high" } },
  { timestamp: at(5), type: "event_msg", payload: { type: "user_message", message: "Fix the failing test", images: [] } },
  { timestamp: at(5), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>...</environment_context>" }] } },
  { timestamp: at(10), type: "response_item", payload: { type: "function_call", name: "shell_command", arguments: JSON.stringify({ command: "npm test", workdir: "/w" }), call_id: "c1" } },
  { timestamp: at(20), type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: "Exit code: 1\nWall time: 9 seconds\nOutput:\n1 failing" } },
  { timestamp: at(20), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 10 } }, rate_limits: {} } },
  { timestamp: at(60), type: "response_item", payload: { type: "custom_tool_call", name: "apply_patch", call_id: "c2", input: "*** Begin Patch\n*** Update File: a.ts\n@@\n-old\n+new\n+extra\n*** End Patch" } },
  { timestamp: at(61), type: "response_item", payload: { type: "custom_tool_call_output", call_id: "c2", output: "Success. Updated the following files:\nM a.ts" } },
  { timestamp: at(90), type: "response_item", payload: { type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["bash", "-lc", "npm test"] }), call_id: "c3" } },
  { timestamp: at(100), type: "response_item", payload: { type: "function_call_output", call_id: "c3", output: JSON.stringify({ output: "ok", metadata: { exit_code: 0, duration_seconds: 9 } }) } },
  { timestamp: at(100), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 20 } }, rate_limits: {} } },
  { timestamp: at(105), type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Fixed." }] } },
  { timestamp: at(106), type: "event_msg", payload: { type: "token_count", info: null, rate_limits: {} } },
]);

test("codex: exact usage from the documented rollout shape; subagents named unsupported, never 0", () => {
  const r = codex.parse(codexLog);
  assert.ok(r.ok);
  assert.equal(r.parsed.version, "0.63.0");
  const u = r.parsed.usage!;
  assert.equal(u.started_at_device, at(5));
  assert.equal(u.ended_at_device, at(105));
  assert.equal(u.active_seconds, 100);
  assert.equal(u.prompt_count, 1, "the injected environment message is not a prompt");
  assert.equal(u.turn_count, 2, "token_count with info is one model response; info null is not");
  assert.deepEqual(u.models, [{ model_id: "gpt-5.1-codex", turns: 2 }]);
  assert.deepEqual(u.tool_calls, { read: 0, edit: 1, write: 0, shell: 2, search: 0, web: 0, mcp: 0, subagent: 0, other: 0 });
  assert.equal(u.ai_lines_added, 2);
  assert.equal(u.ai_lines_removed, 1);
  assert.deepEqual(u.tests, { runs: 2, passed: 1, failed: 1 });
  assert.deepEqual(u.builds, { runs: 0, passed: 0, failed: 0 });
  assert.equal(u.subagents_used, undefined);
  assert.deepEqual(u.unsupported, ["subagents_used"]);
  assertSendable(codex, u);
});

test("codex: exit code from `Exit code: N` text or `metadata.exit_code`; unstated is neither pass nor fail", () => {
  assert.equal(exitCodeOf("Exit code: 0\nWall time: 1 seconds"), 0);
  assert.equal(exitCodeOf(JSON.stringify({ output: "", metadata: { exit_code: 2 } })), 2);
  assert.equal(exitCodeOf("no code here"), undefined);
});

const copilotLog = jsonl([
  { type: "session.start", data: { sessionId: SID, version: 1, producer: "copilot-agent", copilotVersion: "1.0.54", startTime: at(0), context: { cwd: "/w" } }, id: "e0", timestamp: at(0), parentId: null },
  { type: "user.message", data: { content: "Fix the auth bug", transformedContent: "<current_datetime>...</current_datetime>" }, id: "e1", timestamp: at(11), parentId: null },
  { type: "assistant.message", data: { messageId: "m1", model: "claude-sonnet-4.5", content: "", toolRequests: [] }, id: "e2", timestamp: at(17), parentId: "e1" },
  { type: "tool.execution_start", data: { toolCallId: "t1", toolName: "edit", arguments: { path: "/w/a.ts", old_str: "a\nb", new_str: "a\nc\nd" } }, id: "e3", timestamp: at(18), parentId: "e2" },
  { type: "tool.execution_complete", data: { toolCallId: "t1", model: "claude-sonnet-4.5", success: true, result: { content: "ok" } }, id: "e4", timestamp: at(19), parentId: "e3" },
  { type: "tool.execution_start", data: { toolCallId: "t2", toolName: "bash", arguments: { command: "npm test" } }, id: "e5", timestamp: at(27), parentId: "e2" },
  { type: "tool.execution_complete", data: { toolCallId: "t2", success: false, result: { content: "1 failing" } }, id: "e6", timestamp: at(37), parentId: "e5" },
  { type: "subagent.started", data: {}, id: "e7", timestamp: at(47), parentId: "e2" },
  { type: "assistant.message", data: { messageId: "m2", model: "claude-haiku-4.5", content: "sub", parentToolCallId: "t9" }, id: "e8", timestamp: at(57), parentId: "e7" },
  { type: "tool.execution_start", data: { toolCallId: "t3", toolName: "create", arguments: { path: "/w/b.ts", file_text: "1\n2\n3" } }, id: "e9", timestamp: at(67), parentId: "e2" },
  { type: "assistant.message", data: { messageId: "m3", model: "claude-sonnet-4.5", content: "Done" }, id: "e10", timestamp: at(77), parentId: "e9" },
]);

test("copilot_cli: exact usage from the documented events.jsonl shape; tests and builds unsupported", () => {
  const r = copilotCli.parse(copilotLog);
  assert.ok(r.ok);
  assert.equal(r.parsed.version, "1.0.54");
  const u = r.parsed.usage!;
  assert.equal(u.started_at_device, at(0));
  assert.equal(u.ended_at_device, at(77));
  assert.equal(u.active_seconds, 77);
  assert.equal(u.prompt_count, 1);
  assert.equal(u.turn_count, 2, "a sub-agent's turn is not a session turn");
  assert.deepEqual(u.models, [{ model_id: "claude-sonnet-4.5", turns: 2 }]);
  assert.deepEqual(u.tool_calls, { read: 0, edit: 1, write: 1, shell: 1, search: 0, web: 0, mcp: 0, subagent: 0, other: 0 });
  assert.equal(u.ai_lines_added, 5);
  assert.equal(u.ai_lines_removed, 1);
  assert.equal(u.subagents_used, 1);
  assert.equal(u.tests, undefined);
  assert.equal(u.builds, undefined);
  assert.deepEqual(u.unsupported, ["tests", "builds"]);
  assertSendable(copilotCli, u);
});

const agLog = jsonl([
  { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", created_at: at(0), content: "<USER_REQUEST>Add a flag</USER_REQUEST>" },
  { step_index: 1, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at(10), content: "", tool_calls: [{ name: "read_file", args: { Path: "/w/a.ts" } }, { name: "edit_file", args: { Path: "/w/a.ts", Target: "x", Replacement: "x\ny" } }] },
  { step_index: 2, source: "SYSTEM", type: "VIEW_FILE", status: "DONE", created_at: at(12), content: "..." },
  { step_index: 3, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at(20), tool_calls: [{ name: "run_command", args: { CommandLine: "npm test" } }, { name: "invoke_subagent", args: { Subagents: [{ Prompt: "a" }, { Prompt: "b" }] } }] },
  { step_index: 4, source: "SYSTEM", type: "RUN_COMMAND", status: "DONE", created_at: at(40), content: "ok", truncated_fields: ["content"] },
  { step_index: 5, source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", created_at: at(50), content: "Done" },
]);

test("antigravity: exact usage from the documented transcript steps; models, tests and builds unsupported", () => {
  const r = antigravity.parse(agLog);
  assert.ok(r.ok);
  assert.equal(r.parsed.version, undefined, "the transcript stamps no version");
  const u = r.parsed.usage!;
  assert.equal(u.started_at_device, at(0));
  assert.equal(u.ended_at_device, at(50));
  assert.equal(u.active_seconds, 50);
  assert.equal(u.prompt_count, 1);
  assert.equal(u.turn_count, 3);
  assert.deepEqual(u.tool_calls, { read: 1, edit: 1, write: 0, shell: 1, search: 0, web: 0, mcp: 0, subagent: 1, other: 0 });
  assert.equal(u.ai_lines_added, 1);
  assert.equal(u.ai_lines_removed, 0);
  assert.equal(u.subagents_used, 2);
  assert.equal(u.models, undefined);
  assert.deepEqual(u.unsupported, ["models", "tests", "builds"]);
  assertSendable(antigravity, u);
});

test("test_unknown_format_is_held_gap (per adapter): another tool's log is refused, never guessed; an empty log is skipped", () => {
  const claudeLog = sampleTranscript();
  for (const a of [codex, copilotCli, antigravity]) {
    assert.deepEqual(a.parse(claudeLog), { ok: false, reason: "unsupported_format" }, a.id);
    const r = a.parse("");
    assert.ok(r.ok && r.parsed.usage === undefined, `${a.id}: empty`);
  }
  assert.deepEqual(codex.parse(copilotLog), { ok: false, reason: "unsupported_format" });
  assert.deepEqual(copilotCli.parse(agLog), { ok: false, reason: "unsupported_format" });
  assert.deepEqual(antigravity.parse(codexLog), { ok: false, reason: "unsupported_format" });
});

test("test_hook_account_fields_dropped (per adapter): only the four hook fields survive; prompts and emails never do", () => {
  assert.deepEqual(codex.hookInput({ hook_event_name: "SessionEnd", session_id: SID, transcript_path: null, cwd: "/w", model: "gpt-5.1-codex", user_email: "a@b.example" }), { event: "end", sessionId: SID, cwd: "/w", transcriptPath: "" });
  assert.equal(codex.hookInput({ hook_event_name: "PreToolUse", session_id: SID })?.event, undefined);
  assert.deepEqual(copilotCli.hookInput({ sessionId: SID, timestamp: 1764669600000, cwd: "/w", reason: "complete" }), { event: "end", sessionId: SID, cwd: "/w", transcriptPath: "" });
  assert.deepEqual(copilotCli.hookInput({ sessionId: SID, timestamp: at(0), cwd: "/w", source: "new", initialPrompt: "secret plan" }), { event: "start", sessionId: SID, cwd: "/w", transcriptPath: "" });
  assert.equal(copilotCli.hookInput({ sessionId: SID, cwd: "/w" }), undefined, "an event it cannot tell apart is ignored");
  const stop = { hookEventName: "Stop", fullyIdle: true, conversationId: SID, cwd: "/w", workspacePaths: ["/w"], transcriptPath: `~/.gemini/antigravity-cli/brain/${SID}/.system_generated/logs/transcript.jsonl`, modelName: "gemini-3.6-flash-medium", lastUserInput: "secret plan" };
  assert.deepEqual(antigravity.hookInput(stop), { event: "turn", sessionId: SID, cwd: "/w", transcriptPath: join(homedir(), ".gemini", "antigravity-cli", "brain", SID, ".system_generated", "logs", "transcript.jsonl") });
  assert.equal(antigravity.hookInput({ ...stop, fullyIdle: false }), undefined, "background work still running: not a finished turn");
  assert.equal(antigravity.hookInput({ ...stop, hookEventName: "SessionStart" })?.event, "start");
  for (const a of [codex, copilotCli, antigravity]) assert.equal(a.hookInput({ hook_event_name: "SessionEnd", hookEventName: "Stop", fullyIdle: true, session_id: "../x", sessionId: "../x", conversationId: "../x", reason: "x" }), undefined, a.id);
});

test("AIP-H2.8 per adapter: only the tool's own log for this session is read; locateLog finds it when the hook gives no path", () => {
  const home = mkdtempSync(join(tmpdir(), "owl-tools-"));
  const put = (p: string): string => (mkdirSync(join(p, ".."), { recursive: true }), writeFileSync(p, "{}\n"), p);

  const cx = join(home, ".codex");
  const roll = put(join(cx, "sessions", "2026", "12", "02", `rollout-2026-12-02T10-00-00-${SID}.jsonl`));
  assert.equal(codex.logAllowed(roll, cx, SID), true);
  assert.equal(codex.locateLog(cx, SID), roll);
  assert.equal(codex.logAllowed(roll, cx, "other-session"), false);
  assert.equal(codex.logAllowed(put(join(home, "elsewhere", `rollout-x-${SID}.jsonl`)), cx, SID), false);

  const cp = join(home, ".copilot");
  const ev = put(join(cp, "session-state", SID, "events.jsonl"));
  assert.equal(copilotCli.locateLog(cp, SID), ev);
  assert.equal(copilotCli.logAllowed(ev, cp, SID), true);
  assert.equal(copilotCli.logAllowed(ev, cp, "other-session"), false);

  const gm = join(home, ".gemini");
  const tr = put(join(gm, "antigravity", "brain", SID, ".system_generated", "logs", "transcript.jsonl"));
  assert.equal(antigravity.locateLog(gm, SID), tr, "the App's folder is found too");
  assert.equal(antigravity.logAllowed(tr, gm, SID), true);
  assert.equal(antigravity.logAllowed(put(join(gm, "antigravity", "brain", "other", ".system_generated", "logs", "transcript.jsonl")), gm, SID), false);

  assert.equal(codex.defaultHome({ HOME: "/h" }), join("/h", ".codex"));
  assert.equal(copilotCli.defaultHome({ USERPROFILE: "C:\\u" }), join("C:\\u", ".copilot"));
  assert.equal(antigravity.defaultHome({ HOME: "/h" }), join("/h", ".gemini"));
});

test("registry: Codex, Copilot CLI and Antigravity ship usage-only and marked untested; Claude Code alone writes summaries", () => {
  assert.deepEqual(shippedTools().sort(), ["antigravity", "claude_code", "codex", "copilot_cli"]);
  assert.equal(adapterFor("cursor"), undefined);
  for (const id of ["codex", "copilot_cli", "antigravity"] as const) {
    assert.equal(adapterFor(id)!.writesSummary, false, id);
    assert.equal(adapterFor(id)!.testedOnRealLogs, false, id);
  }
  assert.equal(adapterFor("claude_code")!.writesSummary, true);
});

test("openCtx names the OS key entry per tool: master-key for the default tool, master-key-<tool> for others", async () => {
  const accounts: string[] = [];
  const exec = async (_c: string, args: string[], stdin?: string) => {
    if (args[0] === "find-generic-password") accounts.push(args[4]!);
    const m = /-a (\S+) -w/.exec(stdin ?? "");
    if (m) accounts.push(m[1]!);
    return args[0] === "-i" ? { ok: true, out: "" } : { ok: false, out: "", code: 44 };
  };
  for (const tool of ["claude_code", "codex"] as const) await openCtx({ tool, paths: pathsFor(mkdtempSync(join(tmpdir(), "owl-ctx-"))), platform: "darwin", exec, toolHome: "/none" });
  assert.ok(accounts.includes("master-key"));
  assert.ok(accounts.includes("master-key-codex"));
  assert.ok(!accounts.some((a) => a !== "master-key" && a !== "master-key-codex"));
});
