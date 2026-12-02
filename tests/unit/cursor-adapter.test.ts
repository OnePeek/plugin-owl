// Decision 196, decision 272 (T66), spec 9.2, LLD AIP-J2 to J5: the Cursor adapter. The transcript shape is the one seen
// in a local Cursor transcript (keys only); the hook inputs are from cursor.com/docs/hooks. Untested on a pinned real
// session (`testedOnRealLogs: false`).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CURSOR_UNSUPPORTED, cursor, cursorToolKind } from "../../src/adapters/cursor/index.js";
import type { HookEvent } from "../../src/adapters/types.js";
import { handle } from "../../src/hook/enqueue.js";
import { pathsFor } from "../../src/paths.js";
import { buildSession, type BuildMeta } from "../../src/record/build.js";
import { validateRecord } from "../../src/record/schema.js";

const jsonl = (rows: unknown[]): string => rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
const SID = "0d2788dc-03a4-4017-9d17-3e94a3cef310";
const T0 = Date.UTC(2026, 11, 2, 10, 0, 0);

const transcript = jsonl([
  { role: "user", message: { content: [{ type: "text", text: "Add a retry to the uploader" }] } },
  { role: "assistant", message: { content: [{ type: "text", text: "Looking at it." }, { type: "tool_use", name: "Read", input: { path: "a.ts" } }] } },
  { role: "assistant", message: { content: [{ type: "tool_use", name: "StrReplace", input: {} }, { type: "tool_use", name: "Shell", input: {} }] } },
  { role: "user", message: { content: [{ type: "text", text: "Now add a test" }] } },
  { role: "user", message: { content: [{ type: "text", text: "   " }] } },
  { role: "assistant", message: { content: [{ type: "text", text: "Done." }] } },
]);

const hooks: HookEvent[] = [
  { event: "start", ts: T0 },
  { event: "turn", ts: T0 + 60_000, model: "claude-opus-4-7" },
  { event: "turn", ts: T0 + 180_000, model: "claude-opus-4-7" },
  { event: "turn", ts: T0 + 240_000, model: "gpt-5.1" },
  { event: "end", ts: T0 + 900_000 }, // a 11 minute gap: the person away, not counted
];

test("cursor: times, turns and models from the hook events; prompts and tool calls from the transcript; the rest named unsupported", () => {
  const r = cursor.parse(transcript, hooks);
  assert.ok(r.ok);
  const u = r.parsed.usage!;
  assert.equal(u.started_at_device, new Date(T0).toISOString());
  assert.equal(u.ended_at_device, new Date(T0 + 900_000).toISOString());
  assert.equal(u.active_seconds, 240);
  assert.equal(u.prompt_count, 2);
  assert.equal(u.turn_count, 3);
  assert.deepEqual(u.models, [{ model_id: "claude-opus-4-7", turns: 2 }, { model_id: "gpt-5.1", turns: 1 }]);
  assert.deepEqual(u.tool_calls, { read: 1, edit: 1, write: 0, shell: 1, search: 0, web: 0, mcp: 0, subagent: 0, other: 0 });
  assert.deepEqual(u.unsupported, [...CURSOR_UNSUPPORTED]);
  for (const f of CURSOR_UNSUPPORTED) assert.equal(f in u, false, `${f} left out, never 0`);
  const meta: BuildMeta = { tool: "cursor", env: "prod", install_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", seq: 1, prev_hash: "0".repeat(64), created_at_device: "2026-12-02T10:30:00.000Z", key_store: "software", plugin_version: "0.1.0", plugin_build_sha256: "a".repeat(64), prompt_sha256: "b".repeat(64), tool_version: "unknown" };
  assert.deepEqual(validateRecord(buildSession(meta, "11111111-2222-4333-8444-555555555555", u, [], undefined)), []);
});

test("cursor: unknown format is a held gap; an empty log or no hook times gives no usage", () => {
  assert.deepEqual(cursor.parse(jsonl([{ type: "session_meta", payload: {} }]), hooks), { ok: false, reason: "unsupported_format" });
  const empty = cursor.parse("", hooks);
  assert.ok(empty.ok);
  assert.equal(empty.parsed.usage, undefined);
  const noTimes = cursor.parse(transcript, []);
  assert.ok(noTimes.ok);
  assert.equal(noTimes.parsed.usage, undefined, "nothing guessed without times");
});

test("cursor: hook input keeps only the core fields (user_email dropped), maps the four events, skips background agents", () => {
  const common = { conversation_id: SID, generation_id: "g1", model: "claude-opus-4-7-thinking-max", model_id: "claude-opus-4-7", cursor_version: "1.7.2", workspace_roots: ["/w"], user_email: "person@example.com", transcript_path: null };
  const stop = cursor.hookInput({ ...common, hook_event_name: "stop", status: "completed", loop_count: 0 });
  assert.deepEqual(stop, { event: "turn", sessionId: SID, cwd: "/w", transcriptPath: "", model: "claude-opus-4-7" });
  assert.equal(JSON.stringify(stop).includes("example.com"), false);
  assert.equal(cursor.hookInput({ ...common, hook_event_name: "sessionStart", session_id: SID, is_background_agent: false })!.event, "start");
  assert.equal(cursor.hookInput({ ...common, hook_event_name: "sessionStart", session_id: SID, is_background_agent: false })!.model, undefined);
  assert.equal(cursor.hookInput({ ...common, hook_event_name: "preCompact" })!.event, "compact");
  assert.equal(cursor.hookInput({ ...common, conversation_id: undefined, session_id: SID, hook_event_name: "sessionEnd", reason: "user_close" })!.event, "end");
  assert.equal(cursor.hookInput({ ...common, hook_event_name: "sessionEnd", is_background_agent: true }), undefined);
  assert.equal(cursor.hookInput({ ...common, hook_event_name: "afterShellExecution" }), undefined);
  assert.equal(cursor.hookInput({ ...common, hook_event_name: "stop", conversation_id: "../x" }), undefined);
  assert.equal(cursor.hookInput({ ...common, hook_event_name: "stop", model_id: "sk-ant-api03-" + "x".repeat(40) })!.model, "claude-opus-4-7-thinking-max", "a secret-shaped model id is not kept");
});

test("cursor: the hook queues the model and the helper hands queued events back at parse time", () => {
  const home = mkdtempSync(join(tmpdir(), "owl-cursor-"));
  const paths = pathsFor(home);
  const ev = { conversation_id: SID, hook_event_name: "stop", model_id: "claude-opus-4-7", workspace_roots: [home], user_email: "person@example.com", transcript_path: null };
  handle(JSON.stringify(ev), paths, "/nonexistent.js", cursor);
  const line = JSON.parse(readFileSync(join(paths.queueDir, `${SID}.jsonl`), "utf8").trim()) as Record<string, unknown>;
  assert.equal(line["m"], "claude-opus-4-7");
  assert.equal(line["e"], "turn");
  assert.equal(JSON.stringify(line).includes("example.com"), false);
});

test("cursor: transcript found and allowed only under projects/<p>/agent-transcripts, for this session", () => {
  const ch = mkdtempSync(join(tmpdir(), "owl-cursorhome-"));
  const put = (p: string): string => {
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, transcript);
    return p;
  };
  const nested = put(join(ch, "projects", "Users-x-w", "agent-transcripts", SID, `${SID}.jsonl`));
  assert.equal(cursor.locateLog(ch, SID), nested);
  assert.equal(cursor.logAllowed(nested, ch, SID), true);
  const flat = put(join(ch, "projects", "Users-x-v", "agent-transcripts", `${SID}.jsonl`));
  assert.equal(cursor.logAllowed(flat, ch, SID), true);
  assert.equal(cursor.logAllowed(nested, ch, "other-session"), false);
  assert.equal(cursor.logAllowed(put(join(ch, "projects", "p", "elsewhere", `${SID}.jsonl`)), ch, SID), false);
  assert.equal(cursor.logAllowed(put(join(ch, "agent-transcripts", `${SID}.jsonl`)), ch, SID), false);
  assert.equal(cursor.locateLog(ch, "../etc"), undefined);
  assert.equal(cursor.defaultHome({ HOME: "/h" }), join("/h", ".cursor"));
});

test("cursor tool names map to the shared tool-call kinds", () => {
  assert.equal(cursorToolKind("Grep"), "search");
  assert.equal(cursorToolKind("WebFetch"), "web");
  assert.equal(cursorToolKind("Task"), "subagent");
  assert.equal(cursorToolKind("mcp_github_search"), "mcp");
  assert.equal(cursorToolKind("Write"), "write");
  assert.equal(cursorToolKind("Whatever"), "other");
});
