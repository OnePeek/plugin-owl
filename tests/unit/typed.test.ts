// Only the person starts connect, reset, disconnect and projects (LLD 4d, D2, record 926). The `UserPromptExpansion` hook
// writes a one-use ticket when the person types the command; the CLI run inside Claude Code (`CLAUDECODE=1`) needs it. No
// ticket, an old one or another verb's is refused with exit 3 and the fixed sentence; a run from the person's terminal needs
// none; the hook's own first sign-in writes its own ticket. Every process gets its own HOME; nothing reaches the network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { allowed, NOT_TYPED_EXIT, onExpansion, takeTicket, TICKET_MS, typedDir, typedVerb, verbOf, writeTicket } from "../../src/hook/typed.js";
import { notTyped } from "../../src/words/state.js";
import { repoRoot, SYS_PATH } from "../helpers/paths.js";

const T = Date.parse("2026-12-04T10:00:00.000Z");
const root = (): string => mkdtempSync(join(tmpdir(), "owl-typed-"));
const ev = (command: string, sid = "s1"): Record<string, unknown> => ({ hook_event_name: "UserPromptExpansion", session_id: sid, command_name: command, prompt: "canary-typed-7c1", command_args: "secret-arg" });

test("the expansion hook writes a user-only ticket with only {at, session_id} for the four verbs, nothing for the rest", () => {
  const r = root();
  onExpansion(ev("onepeek-owl:connect"), r, T);
  const file = join(typedDir(r), "connect");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { at: T, session_id: "s1" });
  for (const c of ["onepeek-owl:status", "onepeek-owl:pause", "other:connect", "connect", "onepeek-owl:connectx"]) onExpansion(ev(c), r, T);
  assert.deepEqual(readdirSync(typedDir(r)), ["connect"]);
  assert.deepEqual(["onepeek-owl:connect", "onepeek-owl:reset", "onepeek-owl:disconnect", "onepeek-owl:projects"].map(typedVerb), ["connect", "reset", "disconnect", "projects"]);
  assert.deepEqual([verbOf("connect", false), verbOf("connect", true), verbOf("uninstall", false), verbOf("choices", false), verbOf("status", false)], ["connect", "reset", "disconnect", "projects", undefined]);
});

test("a ticket lets exactly one CLI run through; an old ticket, a missing one or another verb's is refused", () => {
  const r = root();
  writeTicket(r, "disconnect", "s1", T);
  assert.deepEqual(allowed(r, "uninstall", false, true, T + 1000), { ok: true });
  assert.deepEqual(allowed(r, "uninstall", false, true, T + 2000), { ok: false, verb: "disconnect" }, "one use");
  writeTicket(r, "connect", "s1", T);
  assert.deepEqual(allowed(r, "connect", true, true, T + 1000), { ok: false, verb: "reset" }, "a connect ticket is not a reset");
  assert.deepEqual(allowed(r, "connect", false, true, T + 1000), { ok: true });
  writeTicket(r, "projects", "s1", T);
  assert.equal(takeTicket(r, "projects", T + TICKET_MS), false, "120 s old");
  assert.equal(existsSync(join(typedDir(r), "projects")), false, "an old ticket is used up too");
  writeTicket(r, "projects", "s1", T + 60_000);
  assert.equal(takeTicket(r, "projects", T), false, "a ticket from the future is refused");
  mkdirSync(typedDir(r), { recursive: true });
  writeFileSync(join(typedDir(r), "reset"), "{not json");
  assert.equal(takeTicket(r, "reset", T), false);
  assert.deepEqual(allowed(r, "status", false, true, T), { ok: true }, "status needs no ticket");
  assert.deepEqual(allowed(r, "uninstall", false, false, T), { ok: true }, "the person's own terminal needs none");
});

test("the real CLI inside Claude Code: refused with exit 3 and the exact sentence; through with the hook's ticket; through from a terminal", () => {
  const home = root();
  const cli = join(repoRoot(), "dist", "src", "cli", "cli.js");
  const hook = join(repoRoot(), "dist", "src", "hook", "enqueue.js");
  const cfg = join(home, ".claude");
  mkdirSync(cfg);
  const env = { PATH: SYS_PATH, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: cfg };
  const run = (args: string[], extra: Record<string, string> = {}) => spawnSync(process.execPath, [cli, ...args], { env: { ...env, ...extra }, encoding: "utf8", timeout: 20_000 });
  for (const [args, verb] of [[["uninstall"], "disconnect"], [["choices"], "projects"], [["connect", "--reset"], "reset"], [["connect"], "connect"]] as const) {
    const r = run([...args], { CLAUDECODE: "1" });
    assert.equal(r.status, NOT_TYPED_EXIT, args.join(" "));
    assert.equal(r.stdout.trim(), notTyped(verb));
    assert.equal(r.stdout.trim(), `Only the person can start this. Ask them to type /onepeek-owl:${verb}.`);
  }
  // the person types /onepeek-owl:disconnect: the hook writes the ticket, the CLI goes on (nothing is connected: it says so)
  const h = spawnSync(process.execPath, [hook], { input: JSON.stringify(ev("onepeek-owl:disconnect")), env, encoding: "utf8", timeout: 10_000 });
  assert.equal(h.status, 0);
  assert.equal(h.stdout, "", "the expansion hook prints nothing");
  assert.ok(existsSync(join(home, ".onepeek", "worklog", "typed", "disconnect")));
  const through = run(["uninstall"], { CLAUDECODE: "1" });
  assert.notEqual(through.status, NOT_TYPED_EXIT, through.stdout);
  assert.ok(!through.stdout.includes("Only the person"));
  const again = run(["uninstall"], { CLAUDECODE: "1" });
  assert.equal(again.status, NOT_TYPED_EXIT, "the ticket was used once");
  const terminal = run(["uninstall"]);
  assert.notEqual(terminal.status, NOT_TYPED_EXIT, "a terminal run needs no ticket");
  // the ticket holds no prompt text and no arguments
  for (const f of [join(home, ".onepeek", "worklog")]) assert.ok(!JSON.stringify(readdirSync(f, { recursive: true })).includes("canary"));
});

test("auto-connect (first message after install) writes its own connect ticket before it starts connect", () => {
  const home = root();
  const build = join(home, "plugin");
  cpSync(join(repoRoot(), "dist", "src"), join(build, "dist", "src"), { recursive: true });
  writeFileSync(join(build, "package.json"), '{"type":"module"}');
  const log = join(home, "started.log");
  writeFileSync(join(build, "dist", "src", "cli", "cli.js"), `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ") + "\\n");`);
  const cfg = join(home, ".claude");
  mkdirSync(cfg);
  const env = { PATH: SYS_PATH, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: cfg, CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "1", DISPLAY: ":99" };
  const r = spawnSync(process.execPath, [join(build, "dist", "src", "hook", "enqueue.js")], { input: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "s1", cwd: "/work/shop", prompt: "x" }), env, encoding: "utf8", timeout: 10_000 });
  assert.equal(r.status, 0);
  const ticket = join(home, ".onepeek", "worklog", "typed", "connect");
  assert.ok(existsSync(ticket));
  const t = JSON.parse(readFileSync(ticket, "utf8")) as { at: number };
  assert.ok(Math.abs(Date.now() - t.at) < 60_000);
  assert.equal(statSync(ticket).mode & 0o777, 0o600);
});
