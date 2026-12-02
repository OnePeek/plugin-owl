// T66 review round 1: a GitHub Copilot CLI session that runs past the 30 minute idle wait is counted once, not twice.
// Its activity hooks keep the queue fresh, and a tool with a session-end hook is not swept as idle before a much longer
// wait, so a second session's drain in the middle never claims the running one.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { copilotCli } from "../../src/adapters/copilot_cli/index.js";
import { ingest } from "../../src/cli/engine.js";
import { makeEnv } from "../helpers/env.js";

const MIN = 60_000;
const A = "019add38-07f3-7e93-ae71-3e0095eb0315";
const B = "019add38-07f3-7e93-ae71-3e0095eb0316";

test("copilot_cli hookInput: userPromptSubmitted and postToolUse are turns; the prompt and tool fields never survive", () => {
  const prompt = copilotCli.hookInput({ sessionId: A, timestamp: 1764669600000, cwd: "/w", prompt: "secret plan" });
  assert.deepEqual(prompt, { event: "turn", sessionId: A, cwd: "/w", transcriptPath: "" });
  const tool = copilotCli.hookInput({ sessionId: A, timestamp: 1764669600000, cwd: "/w", toolName: "bash", toolArgs: "{\"command\":\"ls\"}", toolResult: { resultType: "success", textResultForLlm: "x" } });
  assert.deepEqual(tool, { event: "turn", sessionId: A, cwd: "/w", transcriptPath: "" });
  assert.equal(copilotCli.hookInput({ sessionId: A, cwd: "/w", hookEventName: "postToolUse" })?.event, "turn");
  assert.equal(copilotCli.hookInput({ sessionId: A, cwd: "/w", hookEventName: "userPromptSubmitted" })?.event, "turn");
  assert.equal(copilotCli.sessionEndHook, true);
});

test("a Copilot session running past 30 min while a second session starts and drains gives exactly one record", async () => {
  const env = await makeEnv({});
  const home = mkdtempSync(join(tmpdir(), "owl-copilot-"));
  env.ctx.adapter = copilotCli;
  env.ctx.toolHome = home;
  const T = env.clock.now;
  const ev = (type: string, data: Record<string, unknown>, t: number): string => JSON.stringify({ type, data, id: "x", timestamp: new Date(t).toISOString() }) + "\n";
  const logOf = (sid: string): string => join(home, "session-state", sid, "events.jsonl");
  /** What the hook command does, on the test clock: the adapter reads the payload, one queue line is appended. */
  const hook = (payload: Record<string, unknown>): void => {
    const h = copilotCli.hookInput(payload);
    assert.ok(h, "the hook input is understood");
    mkdirSync(env.ctx.paths.queueDir, { recursive: true });
    appendFileSync(join(env.ctx.paths.queueDir, `${h.sessionId}.jsonl`), JSON.stringify({ e: h.event, ts: env.clock.now, cwd: h.cwd, tp: h.transcriptPath }) + "\n");
  };
  const at = (min: number): void => {
    env.clock.now = T + min * MIN;
  };

  // session A starts and works for two minutes
  mkdirSync(join(home, "session-state", A), { recursive: true });
  writeFileSync(logOf(A), ev("session.start", { sessionId: A, copilotVersion: "1.0.54" }, T));
  hook({ sessionId: A, cwd: "/work/shop", source: "new" });
  at(1);
  appendFileSync(logOf(A), ev("user.message", { content: "hi" }, env.clock.now) + ev("assistant.message", { content: "ok", model: "gpt-5" }, env.clock.now + 500));
  hook({ sessionId: A, cwd: "/work/shop", prompt: "hi" });
  at(2);
  appendFileSync(logOf(A), ev("tool.execution_start", { toolName: "view", toolCallId: "t1", arguments: { path: "a.ts" } }, env.clock.now));
  hook({ sessionId: A, cwd: "/work/shop", toolName: "view", toolArgs: "{}", toolResult: { resultType: "success" } });

  // 38 quiet minutes later (A still open), session B starts, runs and ends: its drains must leave A alone
  at(40);
  mkdirSync(join(home, "session-state", B), { recursive: true });
  writeFileSync(logOf(B), ev("session.start", { sessionId: B, copilotVersion: "1.0.54" }, env.clock.now) + ev("user.message", { content: "other" }, env.clock.now + 1000) + ev("assistant.message", { content: "ok", model: "gpt-5" }, env.clock.now + 2000));
  hook({ sessionId: B, cwd: "/work/shop", source: "new" });
  assert.equal((await ingest(env.ctx)).processed, 0, "B's start drain: A is quiet but not swept, B is running");
  at(41);
  hook({ sessionId: B, cwd: "/work/shop", reason: "complete" });
  assert.equal((await ingest(env.ctx)).processed, 1, "B's end drain takes B only");

  // A carries on and ends at 60 minutes
  at(45);
  appendFileSync(logOf(A), ev("user.message", { content: "more" }, env.clock.now) + ev("assistant.message", { content: "ok", model: "gpt-5" }, env.clock.now + 500));
  hook({ sessionId: A, cwd: "/work/shop", prompt: "more" });
  at(60);
  appendFileSync(logOf(A), ev("user.message", { content: "last" }, env.clock.now - 1000) + ev("assistant.message", { content: "done", model: "gpt-5" }, env.clock.now - 500));
  hook({ sessionId: A, cwd: "/work/shop", reason: "complete" });
  assert.equal((await ingest(env.ctx)).processed, 1, "A's end drain takes A once");
  assert.equal((await ingest(env.ctx)).processed, 0);

  const drafts = env.ctx.spool.items().flatMap((i) => (i.draft ? [i.draft] : []));
  assert.equal(drafts.length, 2, "one record per session");
  const a = drafts.filter((d) => d.usage?.prompt_count === 3);
  assert.equal(a.length, 1, "session A is exactly one record, covering all of it");
  assert.equal(a[0]!.usage!.started_at_device, new Date(T).toISOString());
});
