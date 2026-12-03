// Decision 196, LLD AIP-J: one core, one adapter per tool. These tests pin the core's side of that split.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { claudeCode } from "../../src/adapters/claude_code/index.js";
import { adapterFor } from "../../src/adapters/index.js";
import { TOOL_IDS } from "../../src/adapters/types.js";
import { authorizeUrl, newPkce } from "../../src/auth/pkce.js";
import { parseArgs, parseTool } from "../../src/cli/cli.js";
import { deviceLabel } from "../../src/cli/commands.js";
import { toolAdapter } from "../../src/hook/enqueue.js";
import { defaultPaths } from "../../src/paths.js";
import { buildContent, type BuildMeta, type Content } from "../../src/record/build.js";
import { validateRecord } from "../../src/record/schema.js";

const meta = (tool: BuildMeta["tool"]): BuildMeta => ({ tool, env: "prod", install_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", seq: 1, prev_hash: "0".repeat(64), created_at_device: "2026-11-20T10:00:00.000Z", key_store: "software", plugin_version: "0.2.0", plugin_build_sha256: "a".repeat(64), rules_sha256: "b".repeat(64), tool_version: "1.0.0" });
const facts = { started_at_device: "2026-11-20T09:00:00.000Z", ended_at_device: "2026-11-20T09:30:00.000Z", turn_count: 9 };
const content: Extract<Content, { kind: "insights" }> = { kind: "insights", source: "hourly", period: { start: "2026-11-20", end: "2026-11-20" }, project_ref: "11111111-2222-4333-8444-555555555555", items: [{ topic: "skill", text: "Split a slow import into steps.", asked: false }], consent_version: "insights-1", facts };

test("test_record_tool_equals_install_tool: the record carries the install's tool; an unknown tool is refused", () => {
  for (const tool of TOOL_IDS) {
    const r = buildContent(meta(tool), content);
    assert.equal(r.tool, tool);
    assert.deepEqual(validateRecord(r), []);
  }
  assert.deepEqual(validateRecord({ ...buildContent(meta("codex"), content), tool: "gemini_cli" }), [{ path: "tool", code: "enum" }]);
});

test("test_absent_not_zero: a value Owl did not count is left out, never 0, and there is no unsupported list", () => {
  const { facts: _f, ...none } = content;
  assert.ok(!("facts" in buildContent(meta("claude_code"), none)));
  const r = buildContent(meta("claude_code"), content);
  assert.deepEqual(r.facts, facts);
  assert.ok(!("model_id" in r.facts!));
  assert.deepEqual(validateRecord({ ...r, facts: { ...facts, unsupported: ["turn_count"] } }), [{ path: "facts.unsupported", code: "unknown_field" }]);
  const { turn_count: _t, ...noTurns } = facts;
  assert.ok(validateRecord({ ...r, facts: noTurns }).some((e) => e.path === "facts.turn_count" && e.code === "required"));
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

test("test_hook_account_fields_dropped: only the hook fields of HookInput survive; the log path, the prompt and account fields do not", () => {
  const h = claudeCode.hookInput({ hook_event_name: "SessionEnd", session_id: "s-1", cwd: "/w", transcript_path: "/t.jsonl", prompt: "invented prompt", user_email: "a@b.example", account: { id: 7 } });
  assert.deepEqual(h, { event: "end", sessionId: "s-1", cwd: "/w" });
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
