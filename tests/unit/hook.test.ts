import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { handle } from "../../src/hook/enqueue.js";
import { pathsFor } from "../../src/paths.js";
import { readState, projectKey } from "../../src/state/store.js";
import { repoRoot } from "../helpers/paths.js";
import { writeState } from "../helpers/state.js";

const ev = (name: string, sid = "sess-1", cwd = "/work/shop") => JSON.stringify({ hook_event_name: name, session_id: sid, cwd, transcript_path: "/x/y.jsonl" });
const home = () => pathsFor(mkdtempSync(join(tmpdir(), "owl-hook-")));

test("bad input is ignored and never throws", () => {
  const h = home();
  for (const raw of ["", "not json", "{}", ev("Notification"), ev("Stop", "../../etc/passwd"), JSON.stringify({ hook_event_name: "Stop", session_id: 5 })]) assert.equal(handle(raw, h, "/nonexistent/drain.js"), undefined);
  assert.equal(existsSync(h.queueDir), false);
});

test("a prompt, a log path and account fields are never written down, connected or not", () => {
  const h = home();
  const raw = (name: string) => JSON.stringify({ hook_event_name: name, session_id: "s-1", cwd: "/work/shop", transcript_path: "/planted/log.jsonl", prompt: "planted words", user_email: "planted@person.example" });
  const all = (): string => (existsSync(h.root) ? readdirSync(h.root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name), "utf8")).join("\n") : "");
  for (const connected of [false, true]) {
    if (connected) {
      writeFileSync(h.vaultFile, "{}");
      writeFileSync(join(h.root, "running"), ""); // as connect leaves it
    }
    for (const n of ["SessionStart", "UserPromptSubmit", "Stop", "PreCompact", "SessionEnd"]) handle(raw(n), h, "/nonexistent/drain.js", undefined, false);
    assert.ok(!all().includes("planted"));
    assert.equal(existsSync(h.queueDir), false);
  }
});

test("paused, off and project-off do nothing: no file, and no helper starts", () => {
  for (const st of [{ global: "paused" as const }, { global: "off" as const }, { global: "on" as const, projects: { [projectKey("/work/shop")]: "off" as const } }]) {
    const h = home();
    writeState(h.stateFile, { ...readState(h.stateFile), ...st });
    const before = readdirSync(h.root);
    for (const n of ["SessionStart", "Stop"]) assert.equal(handle(ev(n), h, "/nonexistent/drain.js", undefined, true), undefined);
    assert.deepEqual(readdirSync(h.root), before);
  }
});

test("test_internal_run_never_logs_itself and test_do_not_track_off (real process): no file at all", () => {
  for (const extra of [{ ONEPEEK_WORKLOG_INTERNAL: "1" }, { DO_NOT_TRACK: "1" }, { ONEPEEK_WORKLOG: "off" }]) {
    const dir = mkdtempSync(join(tmpdir(), "owl-hookproc-"));
    const r = spawnSync(process.execPath, [join(repoRoot(), "dist", "src", "hook", "enqueue.js")], { input: ev("SessionStart"), env: { PATH: process.env["PATH"] ?? "", HOME: dir, ...extra }, timeout: 10_000 });
    assert.equal(r.status, 0);
    assert.deepEqual(readdirSync(dir), [], JSON.stringify(extra));
  }
});

test("the hook always exits 0 even when the home is unwritable", () => {
  // HOME under a regular file: every mkdir fails with ENOTDIR on every OS. (HOME under /proc made Linux's recursive mkdir
  // loop forever, which hung CI run 45737752643; a path under a file fails the same way everywhere.)
  const dir = mkdtempSync(join(tmpdir(), "owl-hookro-"));
  const file = join(dir, "not-a-dir");
  writeFileSync(file, "x");
  const r = spawnSync(process.execPath, [join(repoRoot(), "dist", "src", "hook", "enqueue.js")], { input: ev("SessionEnd"), env: { PATH: process.env["PATH"] ?? "", HOME: join(file, "home") }, timeout: 10_000 });
  assert.equal(r.error, undefined, "the hook must exit on its own");
  assert.equal(r.status, 0);
});

test("test_project_hook_cannot_sign: the hook imports no signing, spool, auth or network module", () => {
  const src = readFileSync(join(repoRoot(), "src", "hook", "enqueue.ts"), "utf8");
  const imports = [...src.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  for (const i of imports) assert.ok(!/sign|spool|send|keystore|auth|record|summarise/.test(i!), `hook imports ${i}`);
});

