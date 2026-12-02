// AIP-J6, decision 196: the installer writes only each tool's own user-level hook file, prints every file it wrote, and
// uninstall removes exactly those entries; a person's own hooks are never touched.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("test_installer_writes_and_removes_only_listed: found tools get their own hook file; uninstall leaves the person's hooks exactly as they were", () => {
  const d = device();
  mkdirSync(join(d.home, ".codex"));
  writeFileSync(join(d.home, ".codex", "hooks.json"), JSON.stringify(PERSON_CODEX));
  mkdirSync(join(d.home, ".cursor"));
  writeFileSync(join(d.home, ".cursor", "hooks.json"), JSON.stringify(PERSON_CURSOR));
  mkdirSync(join(d.home, ".copilot"));
  mkdirSync(join(d.home, ".gemini", "antigravity-cli"), { recursive: true });
  mkdirSync(join(d.home, ".gemini", "config"));
  writeFileSync(join(d.home, ".gemini", "config", "hooks.json"), JSON.stringify(PERSON_AG));

  const written = install({ env: d.env, listFile: d.listFile, command: (t) => cmdFor(t), out: d.out });
  const files = written.map((w) => w.file).sort();
  assert.deepEqual(files, [join(d.home, ".codex", "hooks.json"), join(d.home, ".copilot", "hooks", "onepeek-owl.json"), join(d.home, ".cursor", "hooks.json"), join(d.home, ".gemini", "config", "hooks.json")].sort());
  for (const f of files) assert.ok(d.lines.some((l) => l.includes(`wrote ${f}`)), `printed ${f}`);
  assert.ok(d.lines.some((l) => l.includes("/hooks")), "says how to trust Codex hooks");
  assert.ok(d.lines.some((l) => l.includes("Not yet tested on real")), "warns the tools are untested");

  // Codex: the person's Stop hook kept, ours added for SessionStart, Stop, SessionEnd (3 s cap)
  const cx = read(join(d.home, ".codex", "hooks.json"));
  assert.equal(cx["description"], "mine");
  const cxHooks = cx["hooks"] as Record<string, { hooks: { command: string; timeout: number }[] }[]>;
  assert.equal(cxHooks["Stop"]!.length, 2);
  assert.equal(cxHooks["SessionEnd"]![0]!.hooks[0]!.timeout, 3);
  assert.equal(cxHooks["SessionStart"]![0]!.hooks[0]!.command, cmdFor("codex").sh);
  // Copilot: camelCase events (start, end and the two per-activity events), both shell forms on each
  const cp = read(join(d.home, ".copilot", "hooks", "onepeek-owl.json"));
  assert.equal(cp["version"], 1);
  const cpHooks = cp["hooks"] as Record<string, { bash: string; powershell: string }[]>;
  assert.deepEqual(Object.keys(cpHooks).sort(), ["postToolUse", "sessionEnd", "sessionStart", "userPromptSubmitted"]);
  for (const ev of ["sessionStart", "userPromptSubmitted", "postToolUse", "sessionEnd"]) {
    assert.equal(cpHooks[ev]!.length, 1, `one entry for ${ev}`);
    assert.equal(cpHooks[ev]![0]!.powershell, cmdFor("copilot_cli").ps);
    assert.equal(cpHooks[ev]![0]!.bash, cmdFor("copilot_cli").sh);
  }
  // Cursor: the four agent events, the person's stop and afterFileEdit kept
  const cu = read(join(d.home, ".cursor", "hooks.json"));
  assert.deepEqual(Object.keys(cu["hooks"] as object).sort(), ["afterFileEdit", "preCompact", "sessionEnd", "sessionStart", "stop"]);
  // Antigravity: one named group of ours beside the person's
  const ag = read(join(d.home, ".gemini", "config", "hooks.json"));
  assert.deepEqual(Object.keys(ag).sort(), ["my-linter", "onepeek-owl"]);

  // running setup again does not double the entries
  install({ env: d.env, listFile: d.listFile, command: (t) => cmdFor(t), out: d.out });
  assert.equal((read(join(d.home, ".cursor", "hooks.json"))["hooks"] as Record<string, unknown[]>)["stop"]!.length, 2);
  for (const ev of ["sessionStart", "userPromptSubmitted", "postToolUse", "sessionEnd"]) {
    assert.equal((read(join(d.home, ".copilot", "hooks", "onepeek-owl.json"))["hooks"] as Record<string, unknown[]>)[ev]!.length, 1, `Copilot ${ev} not doubled`);
  }

  uninstall({ env: d.env, listFile: d.listFile, out: d.out });
  assert.deepEqual(read(join(d.home, ".codex", "hooks.json")), PERSON_CODEX);
  assert.deepEqual(read(join(d.home, ".cursor", "hooks.json")), PERSON_CURSOR);
  assert.deepEqual(read(join(d.home, ".gemini", "config", "hooks.json")), PERSON_AG);
  assert.equal(existsSync(join(d.home, ".copilot", "hooks", "onepeek-owl.json")), false, "a file only the installer made is deleted");
  assert.equal(existsSync(d.listFile), false);
});

test("installer: a tool that is not installed is skipped and nothing is written for it; --tool picks one", () => {
  const d = device();
  mkdirSync(join(d.home, ".cursor"));
  const w = install({ env: d.env, listFile: d.listFile, command: (t) => cmdFor(t), out: d.out });
  assert.deepEqual(w.map((x) => x.tool), ["cursor"]);
  assert.equal(existsSync(join(d.home, ".codex")), false);
  assert.ok(d.lines.some((l) => l.startsWith("Codex: not found")));
  const d2 = device();
  mkdirSync(join(d2.home, ".cursor"));
  mkdirSync(join(d2.home, ".codex"));
  assert.deepEqual(install({ env: d2.env, listFile: d2.listFile, command: (t) => cmdFor(t), out: d2.out, only: "codex" }).map((x) => x.tool), ["codex"]);
  assert.equal(existsSync(join(d2.home, ".cursor", "hooks.json")), false);
});

test("installer: a hook file that is not JSON is left unchanged; a moved install replaces its old entries", () => {
  const d = device();
  mkdirSync(join(d.home, ".cursor"));
  writeFileSync(join(d.home, ".cursor", "hooks.json"), "{ not json");
  assert.deepEqual(install({ env: d.env, listFile: d.listFile, command: (t) => cmdFor(t), out: d.out }), []);
  assert.equal(readFileSync(join(d.home, ".cursor", "hooks.json"), "utf8"), "{ not json");
  assert.ok(d.lines.some((l) => l.includes("left unchanged")));

  const e = device();
  mkdirSync(join(e.home, ".cursor"));
  install({ env: e.env, listFile: e.listFile, command: (t) => cmdFor(t, "/old/node"), out: e.out });
  install({ env: e.env, listFile: e.listFile, command: (t) => cmdFor(t, "/new/node"), out: e.out });
  const text = readFileSync(join(e.home, ".cursor", "hooks.json"), "utf8");
  assert.equal(text.includes("/old/node"), false);
  uninstall({ env: e.env, listFile: e.listFile, out: e.out });
  assert.equal(existsSync(join(e.home, ".cursor", "hooks.json")), false, "created by the installer, empty after: deleted");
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
