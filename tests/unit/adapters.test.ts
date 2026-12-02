// Decision 196, LLD AIP-J: one core, one adapter per tool. These tests pin the core's side of that split.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { claudeCode } from "../../src/adapters/claude_code/index.js";
import { adapterFor } from "../../src/adapters/index.js";
import { TOOL_IDS, type Adapter } from "../../src/adapters/types.js";
import { authorizeUrl, newPkce } from "../../src/auth/pkce.js";
import { parseArgs, parseTool } from "../../src/cli/cli.js";
import { deviceLabel } from "../../src/cli/commands.js";
import { ingest, send } from "../../src/cli/engine.js";
import { toolAdapter } from "../../src/hook/enqueue.js";
import { defaultPaths } from "../../src/paths.js";
import { buildSession, type BuildMeta } from "../../src/record/build.js";
import { validateRecord } from "../../src/record/schema.js";
import type { Usage } from "../../src/usage/types.js";
import { makeEnv } from "../helpers/env.js";
import { sampleTranscript } from "../helpers/sample.js";

const MIN = 60_000;
const GOOD = JSON.stringify({ summary: "Found a race between cache invalidation and refill that served stale prices after bulk updates, and fixed it by versioning cache entries.", task_type: "bugfix", decisions: ["Chose versioned cache entries over a global lock because writes are rare and a lock blocked the nightly job."], skills: ["TypeScript", "cache invalidation"] });

const meta = (tool: BuildMeta["tool"]): BuildMeta => ({ tool, env: "prod", install_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", seq: 1, prev_hash: "0".repeat(64), created_at_device: "2026-11-20T10:00:00.000Z", key_store: "software", plugin_version: "0.1.0", plugin_build_sha256: "a".repeat(64), prompt_sha256: "b".repeat(64), tool_version: "1.0.0" });
const calls = { read: 1, edit: 0, write: 0, shell: 2, search: 0, web: 0, mcp: 0, subagent: 0, other: 0 };
const base: Usage = { started_at_device: "2026-11-20T09:00:00.000Z", ended_at_device: "2026-11-20T09:30:00.000Z", active_seconds: 900, prompt_count: 4, tool_calls: calls };
const full: Usage = { ...base, turn_count: 9, ai_lines_added: 10, ai_lines_removed: 2, models: [{ model_id: "m-1", turns: 9 }], tests: { runs: 1, passed: 1, failed: 0 }, builds: { runs: 0, passed: 0, failed: 0 }, subagents_used: 0 };

test("test_record_tool_equals_install_tool: the record carries the install's tool; an unknown tool is refused", () => {
  for (const tool of TOOL_IDS) {
    const r = buildSession(meta(tool), "11111111-2222-4333-8444-555555555555", full, [], undefined);
    assert.equal(r.tool, tool);
    assert.deepEqual(validateRecord(r), []);
  }
  const r = { ...buildSession(meta("codex"), "11111111-2222-4333-8444-555555555555", full, [], undefined), tool: "gemini_cli" };
  assert.deepEqual(validateRecord(r), [{ path: "tool", code: "enum" }]);
});

test("test_unsupported_fields_absent_not_zero: a field the tool cannot give is left out and named, never 0", () => {
  const { tests: _t, builds: _b, ...rest } = full;
  const u: Usage = { ...rest, unsupported: ["tests", "builds"] };
  const r = buildSession(meta("cursor"), "11111111-2222-4333-8444-555555555555", u, [], undefined);
  assert.equal(r.usage!.tests, undefined);
  assert.equal(r.usage!.builds, undefined);
  assert.deepEqual(r.usage!.unsupported, ["tests", "builds"]);
  assert.ok(!JSON.stringify(r.usage).includes('"tests":'), "no zero stands in for a missing number");
  assert.deepEqual(validateRecord(r), []);
  // left out and not named: required; named and sent: forbidden; a name that is not an optional field: enum
  const missing = buildSession(meta("cursor"), "11111111-2222-4333-8444-555555555555", { ...rest }, [], undefined);
  assert.deepEqual(validateRecord(missing), [{ path: "usage.tests", code: "required" }, { path: "usage.builds", code: "required" }]);
  const both = buildSession(meta("cursor"), "11111111-2222-4333-8444-555555555555", { ...full, unsupported: ["tests"] }, [], undefined);
  assert.deepEqual(validateRecord(both), [{ path: "usage.tests", code: "forbidden_field" }]);
  const odd = { ...buildSession(meta("codex"), "11111111-2222-4333-8444-555555555555", full, [], undefined) };
  odd.usage = { ...odd.usage!, unsupported: ["prompt_count" as never] };
  assert.deepEqual(validateRecord(odd), [{ path: "usage.unsupported.0", code: "enum" }]);
});

test("test_claude_code_unsupported_refused: Claude Code gives every field, so `unsupported` is never on its records", () => {
  const { tests: _t, ...rest } = full;
  const r = buildSession(meta("claude_code"), "11111111-2222-4333-8444-555555555555", { ...rest, unsupported: ["tests"] }, [], undefined);
  assert.ok(validateRecord(r).some((e) => e.path === "usage.unsupported" && e.code === "forbidden_field"));
});

test("test_core_has_no_tool_names: outside src/adapters no file names a tool id or a tool's display name", () => {
  const src = fileURLToPath(new URL("../../../src", import.meta.url));
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : n.endsWith(".ts") ? [join(d, n)] : []));
  const ids = new RegExp(`["'\`](?:${TOOL_IDS.join("|")})["'\`]|["'\`](?:Claude Code|Codex|Cursor|GitHub Copilot CLI|Antigravity)["'\`]`);
  const hits = walk(src).filter((f) => !relative(src, f).startsWith("adapters")).filter((f) => ids.test(readFileSync(f, "utf8")));
  assert.deepEqual(hits.map((f) => relative(src, f)), []);
});

test("one install per tool: each tool has its own root; the default tool keeps the root it had before", () => {
  const root = join(homedir(), ".onepeek", "worklog");
  assert.equal(defaultPaths().root, root);
  assert.equal(defaultPaths("claude_code").root, root);
  assert.equal(defaultPaths("codex").root, join(root, "tools", "codex"));
  assert.equal(defaultPaths("codex").vaultFile, join(root, "tools", "codex", "vault.enc"));
});

test("sign-in names the tool: device label `<OS> - <Tool>` and the authorize `tool` parameter", () => {
  assert.equal(deviceLabel("darwin", "codex"), "macOS - Codex");
  assert.equal(deviceLabel("linux"), "Linux - Claude Code");
  const u = new URL(authorizeUrl("https://api.example", "/authorize", { clientId: "c", scope: "s", port: 5000, pkce: newPkce(), jkt: "j", deviceLabel: "macOS - Cursor", tool: "cursor" }));
  assert.equal(u.searchParams.get("tool"), "cursor");
});

test("`--tool=<id>` picks the install; anything else is refused", () => {
  assert.equal(toolAdapter([]), claudeCode); // through the registry
  assert.equal(toolAdapter(["--tool=claude_code"]), claudeCode);
  assert.equal(toolAdapter(["--tool=nope"]), undefined);
  assert.equal(toolAdapter(["--tool=codex"]), adapterFor("codex")); // a known tool this build has no adapter for yet: undefined, so the hook stays silent
  assert.equal(parseTool(["status", "--tool=cursor"]), "cursor");
  assert.deepEqual(parseTool(["status", "--tool=../../x"]), { error: "Unknown tool. This tool takes no content." });
  assert.deepEqual(parseArgs(["status", "--tool=cursor"]), { cmd: "status", here: false, reset: false });
  assert.ok("error" in parseArgs(["status", "--tool=a", "--tool=b"]));
});

test("test_hook_account_fields_dropped: only the four hook fields reach the queue", () => {
  const h = claudeCode.hookInput({ hook_event_name: "SessionEnd", session_id: "s-1", cwd: "/w", transcript_path: "/t.jsonl", user_email: "a@b.example", account: { id: 7 } });
  assert.deepEqual(h, { event: "end", sessionId: "s-1", cwd: "/w", transcriptPath: "/t.jsonl" });
});

test("test_unknown_format_is_held_gap: a log the adapter cannot read sends only a content-free held entry", async () => {
  const env = await makeEnv({ summariser: async () => GOOD });
  const unknown: Adapter = { ...claudeCode, parse: () => ({ ok: false, reason: "unsupported_format" }) };
  env.ctx.adapter = unknown;
  env.addSession("u1", sampleTranscript());
  const rep = await ingest(env.ctx);
  assert.equal(rep.held, 1);
  env.clock.now += 11 * MIN;
  await send(env.ctx);
  const r = env.server.accepted[0]!.record;
  assert.equal(r.kind, "held");
  assert.equal(r.reason_code, "unsupported_format");
  assert.equal(r.usage, undefined);
});

test("test_no_summary_without_toolless_headless_mode: a tool that cannot summarise safely sends usage only", async () => {
  let asked = 0;
  const env = await makeEnv({ summariser: async () => (asked++, GOOD), summaries: true });
  env.ctx.adapter = { ...claudeCode, writesSummary: false };
  env.addSession("n1", sampleTranscript());
  await ingest(env.ctx);
  env.clock.now += 11 * MIN;
  await send(env.ctx);
  const r = env.server.accepted[0]!.record;
  assert.equal(r.kind, "session");
  assert.equal(r.insight, undefined);
  assert.equal(asked, 0, "the session text never went to a model");
});

test("each tool's install has its own OS key entry: one tool's uninstall never removes another's key (AIP-J1)", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { openMasterKey } = await import("../../src/keystore/os.js");
  const keys = new Map<string, string>();
  const exec = async (_c: string, args: string[], stdin?: string) => {
    if (args[0] === "find-generic-password") {
      const k = keys.get(args[4]!);
      return k ? { ok: true, out: k + "\n" } : { ok: false, out: "", code: 44 };
    }
    if (args[0] === "-i") {
      const m = /-a (\S+) -w ([0-9a-f]{64})/.exec(stdin ?? "")!;
      keys.set(m[1]!, m[2]!);
      return { ok: true, out: "" };
    }
    if (args[0] === "delete-generic-password") {
      keys.delete(args[4]!);
      return { ok: true, out: "" };
    }
    return { ok: false, out: "" };
  };
  const a = await openMasterKey(mkdtempSync(join(tmpdir(), "owl-k-")), "darwin", exec);
  const b = await openMasterKey(mkdtempSync(join(tmpdir(), "owl-k-")), "darwin", exec, "master-key-codex");
  assert.ok(!a.key.equals(b.key));
  await b.store.remove();
  assert.equal((await a.store.read()).kind, "found", "the Claude Code key survives the Codex uninstall");
});

test("the shared off flag turns every tool's capture off (AIP-C1)", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { pathsFor } = await import("../../src/paths.js");
  const { isOff } = await import("../../src/state/off.js");
  const base = mkdtempSync(join(tmpdir(), "owl-off-"));
  const codex = pathsFor(join(base, "tools", "codex"), join(base, "off"));
  assert.equal(isOff(codex, {}), false);
  writeFileSync(join(base, "off"), "");
  assert.equal(isOff(codex, {}), true);
  assert.equal(defaultPaths("codex").sharedOffFile, defaultPaths().sharedOffFile);
});
