// One source for Claude Code's hooks: the plug-in's hooks/hooks.json. What the installer writes into settings.json (when the
// plug-in is not enabled) is the same events, matchers and timeouts, with the installer's command. Invented paths.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { claudeCode, pluginHooks } from "../../../src/adapters/claude_code/index.js";
import { hookCommand } from "../../../src/install/main.js";
import { repoRoot } from "../../helpers/paths.js";

type Doc = { hooks: Record<string, { matcher?: string; hooks: { type: string; command: string; timeout: number }[] }[]> };

test("claude code: the settings.json hooks the installer writes equal hooks/hooks.json but for the command", () => {
  const plugin = JSON.parse(readFileSync(join(repoRoot(), "hooks", "hooks.json"), "utf8")) as Doc;
  const cmd = hookCommand("/usr/local/bin/node", "/opt/owl/dist/src/hook/enqueue.js", "claude_code")!;
  const written = claudeCode.hookFile!.add({}, cmd) as Doc;
  const swap = (d: Doc): Doc => ({ hooks: Object.fromEntries(Object.entries(d.hooks).map(([ev, gs]) => [ev, gs.map((g) => ({ ...g, hooks: g.hooks.map((h) => ({ ...h, command: "CMD" })) }))])) });
  assert.deepEqual(swap(written), swap(plugin));
  assert.ok(Object.keys(written.hooks).includes("UserPromptSubmit") && written.hooks["PreToolUse"]![0]!.matcher === "AskUserQuestion", "the box and Connect events are there too");
  assert.deepEqual(claudeCode.hookFile!.remove(written, cmd), { hooks: {} }, "and all of them come out again");
});

test("claude code: pluginHooks reads the shipped file's events, matchers and timeouts", () => {
  const h = pluginHooks(join(repoRoot(), "hooks", "hooks.json"));
  assert.deepEqual(h["PostToolUse"], [{ matcher: "AskUserQuestion", timeouts: [5] }]);
  assert.deepEqual(h["SessionStart"], [{ timeouts: [5] }]);
  assert.deepEqual(pluginHooks(), h, "the default path finds the file from dist/");
});
