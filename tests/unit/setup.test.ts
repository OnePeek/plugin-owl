// `owl setup` (decision 198, UC-PLG-001): wires every found tool, connects each in turn (one page per tool), asks nothing
// on the terminal, prints one line and keeps every other detail in the setup log.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pluginEnabled } from "../../src/adapters/claude_code/index.js";
import type { ToolId } from "../../src/adapters/types.js";
import { parseArgs } from "../../src/cli/cli.js";
import { openCtx } from "../../src/cli/ctx.js";
import { setup } from "../../src/cli/setup.js";
import { install } from "../../src/install/index.js";
import { hookCommand } from "../../src/install/main.js";
import { pathsFor } from "../../src/paths.js";
import { FakeServer } from "../helpers/fake.js";
import { fakeBrowser, freePort, NO_OS_STORE, WEB } from "../helpers/env.js";

const cmd = (tool: ToolId) => hookCommand("/usr/local/bin/node", "/opt/owl/dist/src/hook/enqueue.js", tool)!;

interface Run {
  lines: string[];
  pages: { tool: ToolId; urls: string[]; locations: string[] }[];
  server: FakeServer;
  home: string;
  log: string;
  results: Awaited<ReturnType<typeof setup>>;
}

/** A device with the given tool folders; the fake browser approves every page (or as `answer` says, per tool). */
async function runSetup(o: { tools: string[]; prepare?: (home: string) => void; answer?: (tool: ToolId) => string; openFails?: boolean }): Promise<Run> {
  const home = mkdtempSync(join(tmpdir(), "owl-setup-"));
  for (const t of o.tools) mkdirSync(join(home, t), { recursive: true });
  o.prepare?.(home);
  const server = new FakeServer();
  const lines: string[] = [];
  const pages: Run["pages"] = [];
  const ports = new Map<ToolId, number>();
  for (const t of ["claude_code", "codex", "cursor", "copilot_cli", "antigravity"] as ToolId[]) ports.set(t, await freePort());
  const log = join(home, ".onepeek", "worklog", "setup.log");
  const results = await setup({ line: (s) => void lines.push(s) }, {
    env: { HOME: home },
    listFile: join(home, ".onepeek", "worklog", "installed-hooks.json"),
    logFile: log,
    command: cmd,
    open: (tool) => openCtx({ tool, paths: pathsFor(join(home, ".onepeek", "worklog", "tools", tool)), fetchImpl: server.fetch, toolHome: join(home, "none"), summariser: async () => undefined, info: { env: "prod", apiBase: server.base, webBase: WEB, pluginVersion: "0.1.0" }, ...NO_OS_STORE }),
    connectOpts: (tool) => {
      const port = ports.get(tool)!;
      const b = fakeBrowser(port, (st) => o.answer?.(tool).replace("STATE", st) ?? `code=CODE&state=${st}`);
      pages.push({ tool, ...b.seen });
      return { port, timeoutMs: 8000, openUrl: (u: string) => (b.open(u), o.openFails ? false : true) };
    },
  });
  for (let n = 0; n < 100 && pages.some((p) => p.locations.length === 0); n++) await new Promise((r) => setTimeout(r, 20));
  return { lines, pages, server, home, log, results };
}

test("test_setup_wires_and_connects: two tools are wired, then connected in turn, one approval page each", async () => {
  const r = await runSetup({ tools: [".codex", ".cursor"] });
  assert.ok(existsSync(join(r.home, ".codex", "hooks.json")));
  assert.ok(existsSync(join(r.home, ".cursor", "hooks.json")));
  assert.deepEqual(r.pages.map((p) => p.tool), ["codex", "cursor"], "one page per tool, in turn");
  for (const p of r.pages) {
    assert.equal(p.urls.length, 1);
    assert.equal(new URL(p.urls[0]!).searchParams.get("tool"), p.tool);
  }
  assert.deepEqual(r.pages.map((p) => p.locations[0]), [`${WEB}/connect-device/done?result=connected&tool=codex&next=cursor`, `${WEB}/connect-device/done?result=connected&tool=cursor`]);
  assert.deepEqual(r.results.map((x) => [x.tool, x.ok]), [["codex", true], ["cursor", true]]);
  assert.deepEqual(r.lines, ["Connected as me@example.test. Logging is on for Codex and Cursor."]);
  // a second run connects nothing again and opens no page
  const again = await setup({ line: () => undefined }, { env: { HOME: r.home }, listFile: join(r.home, ".onepeek", "worklog", "installed-hooks.json"), logFile: r.log, command: cmd, open: (tool) => openCtx({ tool, paths: pathsFor(join(r.home, ".onepeek", "worklog", "tools", tool)), fetchImpl: r.server.fetch, toolHome: join(r.home, "none"), info: { env: "prod", apiBase: r.server.base, webBase: WEB, pluginVersion: "0.1.0" }, ...NO_OS_STORE }), connectOpts: () => ({ openUrl: () => assert.fail("no page on a re-run") }) });
  assert.ok(again.every((x) => x.ok));
});

test("test_no_terminal_question: setup and connect never read stdin and take no answer from arguments", async () => {
  const desc = Object.getOwnPropertyDescriptor(process, "stdin")!;
  let touched = false;
  Object.defineProperty(process, "stdin", { configurable: true, get: () => ((touched = true), desc.get!.call(process)) });
  try {
    const r = await runSetup({ tools: [".codex"] });
    assert.ok(r.results[0]?.ok);
  } finally {
    Object.defineProperty(process, "stdin", desc);
  }
  assert.equal(touched, false, "stdin was read");
  for (const f of ["cli.js", "commands.js", "setup.js"]) {
    const src = readFileSync(new URL(`../../src/cli/${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /node:readline|process\.stdin|setRawMode/, f);
  }
  for (const a of ["--summaries=yes", "--yes", "yes"]) assert.ok("error" in parseArgs(["setup", a]), a);
});

test("test_quiet_output_one_line: one line on success, failures named in it, the URL only when no browser opens; details in the log", async () => {
  const r = await runSetup({ tools: [".codex", ".cursor"], answer: (t) => (t === "cursor" ? "error=access_denied&state=STATE" : "code=CODE&state=STATE") });
  assert.deepEqual(r.lines, ["Connected as me@example.test. Logging is on for Codex; not connected: Cursor (you cancelled in the browser)."]);
  assert.equal(r.pages[1]!.locations[0], `${WEB}/connect-device/done?result=cancelled&tool=cursor`);
  const log = readFileSync(r.log, "utf8");
  assert.match(log, /Codex: wrote /);
  assert.match(log, /Codex runs a new hook only after you trust it/);
  assert.match(log, /Cursor: not connected \(you cancelled in the browser\)/);
  const none = await runSetup({ tools: [] });
  assert.deepEqual(none.lines, ["No AI coding tool was found on this computer, so nothing was connected."]);
  const noBrowser = await runSetup({ tools: [".codex"], openFails: true });
  assert.equal(noBrowser.lines.length, 2);
  assert.match(noBrowser.lines[0]!, /^Open this page in your browser to connect Codex: https:\/\//);
  assert.equal(noBrowser.lines[1], "Connected as me@example.test. Logging is on for Codex.");
});

test("test_claude_code_hooks_skipped_when_plugin_enabled: user-level hooks only without the plug-in; connected either way", async () => {
  const settings = { theme: "dark", enabledPlugins: { "onepeek-owl@onepeek": true } };
  const withPlugin = await runSetup({ tools: [".claude"], prepare: (h) => writeFileSync(join(h, ".claude", "settings.json"), JSON.stringify(settings)) });
  assert.deepEqual(JSON.parse(readFileSync(join(withPlugin.home, ".claude", "settings.json"), "utf8")), settings, "settings untouched: no double counting");
  assert.deepEqual(withPlugin.lines, ["Connected as me@example.test. Logging is on for Claude Code."]);
  assert.match(readFileSync(withPlugin.log, "utf8"), /plug-in is enabled/);

  const without = await runSetup({ tools: [".claude"], prepare: (h) => writeFileSync(join(h, ".claude", "settings.json"), JSON.stringify({ theme: "dark", enabledPlugins: { "onepeek-owl@onepeek": false } })) });
  const doc = JSON.parse(readFileSync(join(without.home, ".claude", "settings.json"), "utf8")) as { theme: string; hooks: Record<string, { hooks: { command: string }[] }[]> };
  assert.equal(doc.theme, "dark", "the person's settings are kept");
  assert.deepEqual(Object.keys(doc.hooks).sort(), ["PreCompact", "SessionEnd", "SessionStart", "Stop"]);
  assert.equal(doc.hooks["Stop"]![0]!.hooks[0]!.command, cmd("claude_code").sh);
  assert.deepEqual(without.lines, ["Connected as me@example.test. Logging is on for Claude Code."]);

  assert.equal(pluginEnabled(join(withPlugin.home, "missing.json")), false);
  const d = mkdtempSync(join(tmpdir(), "owl-cc-"));
  writeFileSync(join(d, "s.json"), JSON.stringify({ enabledPlugins: { "onepeek-owl-fake@x": true } }));
  assert.equal(pluginEnabled(join(d, "s.json")), false, "only the onepeek-owl plug-in counts");
  // the installer on its own (onepeek-owl-setup) follows the same rule
  const lines: string[] = [];
  assert.deepEqual(install({ env: { HOME: withPlugin.home }, listFile: join(d, "list.json"), command: cmd, only: "claude_code", out: (s) => void lines.push(s) }), []);
});
