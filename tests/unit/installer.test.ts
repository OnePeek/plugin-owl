// AIP-J6, decision 196: the installer writes only each tool's own user-level hook file, prints every file it wrote, and
// uninstall removes exactly those entries; a person's own hooks are never touched.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { antigravity } from "../../src/adapters/antigravity/index.js";
import { codex } from "../../src/adapters/codex/index.js";
import { copilotCli } from "../../src/adapters/copilot_cli/index.js";
import { cursor } from "../../src/adapters/cursor/index.js";
import type { HookCommand } from "../../src/adapters/hookfiles.js";
import type { ToolId } from "../../src/adapters/types.js";
import { install, uninstall } from "../../src/install/index.js";
import { hookCommand, parseSetupArgs } from "../../src/install/main.js";

const cmdFor = (tool: ToolId, node = "/usr/local/bin/node"): HookCommand => hookCommand(node, "/opt/owl/dist/src/hook/enqueue.js", tool)!;
const read = (f: string): Record<string, unknown> => JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown>;

function device(): { home: string; env: Record<string, string>; listFile: string; lines: string[]; out: (s: string) => void } {
  const home = mkdtempSync(join(tmpdir(), "owl-setup-"));
  const lines: string[] = [];
  return { home, env: { HOME: home }, listFile: join(home, ".onepeek", "worklog", "installed-hooks.json"), lines, out: (s) => void lines.push(s) };
}

const PERSON_CODEX = { hooks: { Stop: [{ hooks: [{ type: "command", command: "python3 ~/.codex/hooks/mine.py" }] }] }, description: "mine" };
const PERSON_CURSOR = { version: 1, hooks: { stop: [{ command: "./hooks/audit.sh" }], afterFileEdit: [{ command: "./format.sh" }] } };
const PERSON_AG = { "my-linter": { PostToolUse: [{ matcher: "run_command", hooks: [{ command: "./lint.sh" }] }] } };

test("test_installer_writes_and_removes_only_listed: what an older build wrote for the other tools is removed; the person's hooks stay as they were", () => {
  const d = device();
  const files = { codex: join(d.home, ".codex", "hooks.json"), cursor: join(d.home, ".cursor", "hooks.json"), copilot_cli: join(d.home, ".copilot", "hooks", "onepeek-owl.json"), antigravity: join(d.home, ".gemini", "config", "hooks.json") } as const;
  const own = { codex: PERSON_CODEX, cursor: PERSON_CURSOR, copilot_cli: undefined, antigravity: PERSON_AG } as const;
  const written = ([codex, cursor, copilotCli, antigravity] as const).map((a) => {
    const file = files[a.id as keyof typeof files];
    const mine = own[a.id as keyof typeof own];
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(a.hookFile!.add(mine ?? {}, cmdFor(a.id))));
    return { tool: a.id, file, created: mine === undefined, cmd: cmdFor(a.id) };
  });
  mkdirSync(dirname(d.listFile), { recursive: true });
  writeFileSync(d.listFile, JSON.stringify({ written }));
  uninstall({ env: d.env, listFile: d.listFile, out: d.out });
  assert.deepEqual(read(files.codex), PERSON_CODEX);
  assert.deepEqual(read(files.cursor), PERSON_CURSOR);
  assert.deepEqual(read(files.antigravity), PERSON_AG);
  assert.equal(existsSync(files.copilot_cli), false, "a file only the installer made is deleted");
  assert.equal(existsSync(d.listFile), false);
});

test("installer: a hook file that is not JSON is left unchanged; a moved install replaces its old entries", () => {
  const d = device();
  mkdirSync(join(d.home, ".claude"));
  const file = join(d.home, ".claude", "settings.json");
  writeFileSync(file, "{ not json");
  assert.deepEqual(install({ env: d.env, listFile: d.listFile, command: (t) => cmdFor(t), out: d.out }), []);
  assert.equal(readFileSync(file, "utf8"), "{ not json");
  assert.ok(d.lines.some((l) => l.includes("left unchanged")));

  const e = device();
  mkdirSync(join(e.home, ".claude"));
  const f = join(e.home, ".claude", "settings.json");
  for (const node of ["/old/node", "/new/node", "/new/node"]) install({ env: e.env, listFile: e.listFile, command: (t) => cmdFor(t, node), out: e.out });
  assert.equal(readFileSync(f, "utf8").includes("/old/node"), false);
  assert.equal((read(f)["hooks"] as Record<string, unknown[]>)["Stop"]!.length, 1, "not doubled");
  uninstall({ env: e.env, listFile: e.listFile, out: e.out });
  assert.equal(existsSync(f), false, "created by the installer, empty after: deleted");
});

test("hook file shapes match each tool's documented format", () => {
  const c = cmdFor("cursor");
  assert.deepEqual(cursor.hookFile!.add({}, c), { version: 1, hooks: { sessionStart: [{ command: c.sh, timeout: 5 }], stop: [{ command: c.sh, timeout: 5 }], preCompact: [{ command: c.sh, timeout: 5 }], sessionEnd: [{ command: c.sh, timeout: 5 }] } });
  const a = cmdFor("antigravity");
  assert.deepEqual(antigravity.hookFile!.add({}, a), { "onepeek-owl": { SessionStart: [{ type: "command", command: a.sh, timeout: 5 }], Stop: [{ type: "command", command: a.sh, timeout: 5 }] } });
  assert.equal(codex.hookFile!.path("/h/.codex"), join("/h/.codex", "hooks.json"));
  assert.equal(copilotCli.hookFile!.path("/h/.copilot"), join("/h/.copilot", "hooks", "onepeek-owl.json"));
  const cc = cmdFor("copilot_cli");
  const mine = { type: "command", bash: "my-lint", powershell: "my-lint", timeoutSec: 5 };
  const withOurs = copilotCli.hookFile!.add({ version: 1, hooks: { postToolUse: [mine] } }, cc);
  assert.deepEqual(Object.keys(withOurs["hooks"] as object).sort(), ["postToolUse", "sessionEnd", "sessionStart", "userPromptSubmitted"]);
  assert.deepEqual(copilotCli.hookFile!.remove(withOurs, cc), { version: 1, hooks: { postToolUse: [mine] } }, "uninstall removes all four of ours, keeps the person's");
  assert.equal(copilotCli.hookFile!.empty(copilotCli.hookFile!.remove(copilotCli.hookFile!.add({}, cc), cc)), true);
  assert.equal(antigravity.hookFile!.path("/h/.gemini"), join("/h/.gemini", "config", "hooks.json"));
  assert.equal(c.sh, '"/usr/local/bin/node" "/opt/owl/dist/src/hook/enqueue.js" --tool=cursor');
  assert.equal(hookCommand('/we"ird/node', "/x.js", "cursor"), undefined);
});

test("setup takes only a verb and a known tool id: no content", () => {
  assert.deepEqual(parseSetupArgs(["install"]), { verb: "install" });
  assert.deepEqual(parseSetupArgs(["uninstall", "--tool=cursor"]), { verb: "uninstall", only: "cursor" });
  assert.ok("error" in parseSetupArgs(["install", "hello"]));
  assert.ok("error" in parseSetupArgs(["install", "--tool=vim"]));
  assert.ok("error" in parseSetupArgs([]));
});
