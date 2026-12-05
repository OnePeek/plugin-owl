// AIP-C3 and C4 (decision 200): sign-in starts by itself once, a prompt event leaves no text anywhere, and a disconnected
// plug-in stays quiet. Every hook process gets its own HOME and CLAUDE_CONFIG_DIR and a stub build tree whose `cli.js` only
// notes that it was started, so no browser, key store or network is ever reached.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { connect, uninstall } from "../../src/cli/commands.js";
import { OPENED } from "../../src/hook/enqueue.js";
import { NOT_CONNECTED_NUDGE } from "../../src/words/state.js";
import { interactive } from "../../src/state/env.js";
import { openCtx } from "../../src/cli/ctx.js";
import { fakeBrowser, freePort, makeEnv, NO_OS_STORE } from "../helpers/env.js";
import { repoRoot, SYS_PATH } from "../helpers/paths.js";

const PROMPT = "canary-prompt-text-93f1";
const SECRET_CWD = "/work/shop";

interface Device {
  home: string;
  cfg: string;
  root: string;
  env: Record<string, string>;
  hook: string;
  opened(): number;
}

function device(): Device {
  const home = mkdtempSync(join(tmpdir(), "owl-auto-"));
  const build = join(home, "plugin");
  cpSync(join(repoRoot(), "dist", "src"), join(build, "dist", "src"), { recursive: true });
  writeFileSync(join(build, "package.json"), '{"type":"module"}');
  const log = join(home, "started.log");
  // the stub stands in for `cli.js connect`: one line per start, holding its arguments
  writeFileSync(join(build, "dist", "src", "cli", "cli.js"), `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n");`);
  const cfg = join(home, ".claude");
  mkdirSync(cfg);
  return {
    home,
    cfg,
    root: join(home, ".onepeek", "worklog"),
    env: { PATH: SYS_PATH, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "1", DISPLAY: ":99" },
    hook: join(build, "dist", "src", "hook", "enqueue.js"),
    opened: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").length : 0),
  };
}

const ev = (name: string, sid = "s1"): string => JSON.stringify({ hook_event_name: name, session_id: sid, cwd: SECRET_CWD, transcript_path: "/x/y.jsonl", prompt: PROMPT });
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 700));

function fire(d: Device, name = "UserPromptSubmit", extra: Record<string, string> = {}): string {
  const r = spawnSync(process.execPath, [d.hook], { input: ev(name), env: { ...d.env, ...extra }, encoding: "utf8", timeout: 10_000 });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, "");
  return r.stdout;
}

const allFiles = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? allFiles(join(dir, n)) : [join(dir, n)]));

test("test_parallel_starts_open_one_page: ten sessions at once start connect once, and one of them says why", async () => {
  const d = device();
  const outs = await Promise.all(
    Array.from({ length: 10 }, (_, i) => new Promise<string>((resolve) => {
      const p = spawn(process.execPath, [d.hook], { env: d.env, stdio: ["pipe", "pipe", "ignore"] });
      let out = "";
      p.stdout.on("data", (b) => (out += String(b)));
      p.on("close", (code) => {
        assert.equal(code, 0);
        resolve(out);
      });
      p.stdin.end(ev(i % 2 ? "UserPromptSubmit" : "SessionStart", `s${i}`));
    })),
  );
  await settle();
  assert.equal(d.opened(), 1);
  assert.equal(readFileSync(join(d.home, "started.log"), "utf8"), "connect --tool=claude_code\n");
  // the one start says why: a prompt's "opening" line, or a session start's "isn't connected" line (LLD 4e J23)
  assert.equal(outs.filter((o) => o.includes(OPENED) || o.includes(NOT_CONNECTED_NUDGE)).length, 1);
});

test("test_no_second_open_after_cancel: whatever the first page ended in, later events open nothing", async () => {
  const d = device();
  assert.deepEqual(JSON.parse(fire(d)), { systemMessage: OPENED });
  for (const e of ["UserPromptSubmit", "SessionStart", "UserPromptSubmit"]) assert.ok(!fire(d, e).includes(OPENED));
  await settle();
  assert.equal(d.opened(), 1);
});

test("a hand-run connect that is cancelled also counts as asked", async () => {
  const env = await makeEnv({ connected: false });
  const port = await freePort();
  const r = await connect(env.ctx, { line: () => undefined }, { port, timeoutMs: 8000, openUrl: fakeBrowser(port, (st) => `error=access_denied&state=${st}`).open });
  assert.equal(r.cancelled, true);
  assert.ok(existsSync(env.ctx.paths.askedFile));
});

test("test_off_dnt_headless_open_nothing", async () => {
  const cases: Record<string, Record<string, string>> = {
    dnt: { DO_NOT_TRACK: "1" },
    off: { ONEPEEK_WORKLOG: "off" },
    helper: { ONEPEEK_WORKLOG_INTERNAL: "1" },
    ci: { CI: "true" },
    headless: { CLAUDE_CODE_ENTRYPOINT: "sdk-cli", CLAUDE_CODE_SESSION_ATTENDED: "0" },
    unattended: { CLAUDE_CODE_SESSION_ATTENDED: "0" },
    editor: { CLAUDE_CODE_ENTRYPOINT: "claude-vscode" },
    unknown: { CLAUDE_CODE_ENTRYPOINT: "" },
  };
  for (const [name, extra] of Object.entries(cases)) {
    const d = device();
    for (const e of ["UserPromptSubmit", "SessionStart"]) assert.ok(!fire(d, e, extra).includes(OPENED), name);
    assert.equal(existsSync(join(d.root, "asked")), false, name);
    await settle();
    assert.equal(d.opened(), 0, name);
  }
  const files: Record<string, (d: Device) => void> = {
    "off flag": (d) => writeFileSync(join(d.root, "off"), ""),
    "global off": (d) => writeFileSync(join(d.root, "state.json"), JSON.stringify({ global: "off" })),
    paused: (d) => writeFileSync(join(d.root, "state.json"), JSON.stringify({ global: "paused" })),
    connected: (d) => writeFileSync(join(d.root, "vault.enc"), "{}"),
  };
  for (const [name, put] of Object.entries(files)) {
    const d = device();
    mkdirSync(d.root, { recursive: true });
    put(d);
    assert.equal(fire(d), "", name);
    await settle();
    assert.equal(d.opened(), 0, name);
  }
});

test("other hook events and other tools never open the page", async () => {
  const d = device();
  for (const e of ["Stop", "PreCompact"]) fire(d, e);
  spawnSync(process.execPath, [d.hook, "--tool=codex"], { input: ev("SessionStart"), env: d.env, timeout: 10_000 });
  await settle();
  assert.equal(d.opened(), 0);
});

test("interactive: Linux without a desktop cannot open a page", () => {
  const e = { CLAUDE_CODE_ENTRYPOINT: "cli" };
  assert.equal(interactive(e, "linux"), false);
  assert.equal(interactive({ ...e, WAYLAND_DISPLAY: "w" }, "linux"), true);
  assert.equal(interactive(e, "darwin"), true);
  assert.equal(interactive({ ...e, CI: "false" }, "darwin"), true);
});

test("test_prompt_text_in_no_file: nothing is queued, and no file or output holds the prompt", async () => {
  const d = device();
  const said = fire(d) + fire(d);
  await settle();
  assert.equal(existsSync(join(d.root, "queue")), false);
  assert.ok(!said.includes(PROMPT));
  for (const f of allFiles(d.home)) assert.ok(!readFileSync(f, "utf8").includes(PROMPT), f);
  for (const f of allFiles(d.root)) assert.ok(!readFileSync(f, "utf8").includes(SECRET_CWD), f);
});

test("nothing is written into the plug-in folder, which an update replaces", async () => {
  const d = device();
  const before = allFiles(join(d.home, "plugin"));
  for (const e of ["SessionStart", "UserPromptSubmit", "Stop"]) fire(d, e);
  await settle();
  assert.deepEqual(allFiles(join(d.home, "plugin")), before);
});

test("disconnect: the plug-in stays quiet, an update changes nothing, a reinstall asks once again", async () => {
  const d = device();
  const at = Date.parse("2026-12-03T10:00:00Z");
  mkdirSync(d.root, { recursive: true });
  writeFileSync(join(d.root, "disconnected"), String(at));
  const list = join(d.cfg, "plugins", "installed_plugins.json");
  mkdirSync(join(d.cfg, "plugins"));
  const installed = (installedAt: string, lastUpdated: string): void => writeFileSync(list, JSON.stringify({ version: 2, plugins: { "onepeek-owl@onepeek": [{ scope: "user", installedAt, lastUpdated }] } }));
  assert.equal(fire(d), ""); // no list at all
  installed("2026-12-01T00:00:00Z", "2026-12-04T00:00:00Z");
  for (const e of ["UserPromptSubmit", "SessionStart", "Stop"]) assert.equal(fire(d, e), "");
  assert.equal(existsSync(join(d.root, "queue")), false);
  installed("2026-12-04T00:00:00Z", "2026-12-04T00:00:00Z");
  assert.ok(fire(d).includes(OPENED));
  assert.equal(fire(d), "");
  await settle();
  assert.equal(d.opened(), 1);
});

test("uninstall revokes, removes the asked marker and every secret, and a page still open cannot connect again", async () => {
  const env = await makeEnv();
  assert.ok(existsSync(env.ctx.paths.askedFile));
  assert.equal(await uninstall(env.ctx, { line: () => undefined }), true);
  const left = allFiles(env.ctx.paths.root).map((f) => f.slice(env.ctx.paths.root.length + 1));
  assert.deepEqual(left, ["disconnected"]);
  assert.ok(await openCtx({ paths: env.ctx.paths, ...NO_OS_STORE }), "a reinstall can make a new key");

  const late = await makeEnv({ connected: false });
  const port = await freePort();
  const b = fakeBrowser(port, (st) => `code=CODE&state=${st}`);
  const r = await connect(late.ctx, { line: () => undefined }, {
    port,
    timeoutMs: 8000,
    openUrl: async (u) => {
      await uninstall(late.ctx, { line: () => undefined });
      b.open(u);
    },
  });
  assert.equal(r.ok, false);
  assert.equal(existsSync(late.ctx.paths.vaultFile), false);
});

test("without Node the hook says so once and the session goes on", () => {
  const home = mkdtempSync(join(tmpdir(), "owl-nonode-"));
  const bin = join(home, "bin");
  mkdirSync(bin);
  for (const c of ["sh", "mkdir"]) symlinkSync(existsSync(`/bin/${c}`) ? `/bin/${c}` : `/usr/bin/${c}`, join(bin, c));
  const hooks = (JSON.parse(readFileSync(join(repoRoot(), "hooks", "hooks.json"), "utf8")) as { hooks: Record<string, { hooks: { command: string }[] }[]> }).hooks;
  assert.deepEqual(Object.keys(hooks).sort(), ["PostToolUse", "PreCompact", "PreToolUse", "SessionEnd", "SessionStart", "Stop", "UserPromptExpansion", "UserPromptSubmit"]);
  const run = (e: string, extra: Record<string, string> = {}): string => {
    const cmd = hooks[e]![0]!.hooks[0]!.command;
    const r = spawnSync("/bin/sh", ["-c", cmd], { input: ev(e), env: { PATH: bin, HOME: home, CLAUDE_PLUGIN_ROOT: repoRoot(), ...extra }, encoding: "utf8", timeout: 10_000 });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  assert.equal(run("UserPromptSubmit", { DO_NOT_TRACK: "1" }), "");
  assert.match((JSON.parse(run("UserPromptSubmit")) as { systemMessage: string }).systemMessage, /needs Node\.js/);
  assert.equal(run("Stop"), "");
});
