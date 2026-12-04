// The one file that says Owl runs: without it everything is paused, for every process. A pause or an off takes it away first,
// which works on a full disk; a resume puts it back last.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { changeMode, notConnected, orderMode, status, uninstall } from "../../src/cli/commands.js";
import { send } from "../../src/cli/engine.js";
import { onAsk, type HookOut } from "../../src/hook/ask.js";
import { handle } from "../../src/hook/enqueue.js";
import { saveDeps } from "../../src/mcp/wire.js";
import { quiet } from "../../src/ask/token.js";
import type { Paths } from "../../src/paths.js";
import { choiceOf, markChoiceSent, setChoice, type Choice } from "../../src/project/choices.js";
import { folderKey, projectOf } from "../../src/project/key.js";
import { itemQuestion } from "../../src/ask/items.js";
import { ChoicesPage } from "../../src/project/page.js";
import { projectQuestion } from "../../src/project/question.js";
import { boundTo, readState, stopAll } from "../../src/state/store.js";
import { boxOf, ready, saveReady } from "../helpers/draft.js";
import { connectViaLoopback, makeEnv, type Env } from "../helpers/env.js";
import { CAN_MAKE_DISK, makeDisk, type Disk } from "../helpers/full-disk.js";
import { repoRoot, SYS_PATH } from "../helpers/paths.js";

const say = (env: Env): { line: (s: string) => void } => ({ line: (s) => void env.lines.push(s) });
const runFile = (p: Paths): string => join(p.root, "running");
const runs = (p: Paths): string[] => readdirSync(p.root).filter((n) => n.startsWith("running"));
const insights = (env: Env): number => env.server.accepted.filter((r) => r.record.kind === "insights").length;
const here = (p: Paths): string => readState(p.stateFile).global;
const dist = (f: string): string => JSON.stringify(join(repoRoot(), "dist", f));
const start = (code: string): { p: ReturnType<typeof spawn>; done: Promise<string> } => {
  const home = mkdtempSync(join(tmpdir(), "owl-run-home-"));
  const p = spawn(process.execPath, ["--input-type=module", "-e", code], { env: { PATH: SYS_PATH, HOME: home, CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_ENTRYPOINT: "cli" }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  for (const s of [p.stdout, p.stderr]) s?.on("data", (d) => void (out += d));
  return { p, done: new Promise((r) => p.once("close", (c, sig) => r(`${out}${sig ?? (c ? `exit ${c}` : "")}`))) };
};
const command = (paths: Paths, mode: string): string => `const { orderMode } = await import(${dist("src/cli/commands.js")}); const ok = orderMode(${JSON.stringify(paths)}, { line() {} }, ${JSON.stringify(mode)}, undefined);`;
/** What a process of its own sees. */
const later = (p: Paths): string => {
  const home = mkdtempSync(join(tmpdir(), "owl-run-home-"));
  const code = `const { quiet } = await import(${dist("src/ask/token.js")}); process.stdout.write(quiet(${JSON.stringify(p)}) ? "quiet" : "runs");`;
  return execFileSync(process.execPath, ["--input-type=module", "-e", code], { env: { PATH: SYS_PATH, HOME: home, CLAUDE_CONFIG_DIR: home } }).toString();
};

interface World {
  env: Env;
  paths: Paths;
  dir: string;
  mine: Choice;
}
async function world(at = tmpdir()): Promise<World> {
  const was = process.env["TMPDIR"];
  process.env["TMPDIR"] = at;
  let env: Env;
  try {
    env = await makeEnv();
  } finally {
    if (was === undefined) delete process.env["TMPDIR"];
    else process.env["TMPDIR"] = was;
  }
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-full-")));
  const p = { key: folderKey(dir), name: "here", path: dir, kind: "folder" as const };
  const q = projectQuestion(projectOf(dir)!);
  const call = { session_id: "chat-1", cwd: dir, tool_name: "AskUserQuestion", tool_use_id: "call-1", tool_input: { questions: [q] } };
  for (const n of ["SessionStart", "PreToolUse"]) onAsk({ hook_event_name: n, ...call }, env.ctx.paths, true, env.clock.now);
  const mine = setChoice(boxOf(env.ctx), p, true, env.clock.now);
  markChoiceSent(boxOf(env.ctx), mine);
  await saveReady(env.ctx, ready("old", env.clock.now, boundTo(env.ctx.paths)!, mine.ref));
  return { env, paths: env.ctx.paths, dir, mine };
}
const answer = (w: World, said: string, more: object = {}): HookOut => {
  const q = projectQuestion(projectOf(w.dir)!);
  const ev = { hook_event_name: "PostToolUse", session_id: "chat-1", cwd: w.dir, tool_name: "AskUserQuestion", tool_use_id: "call-1", tool_input: { questions: [q] }, tool_response: { questions: [q], answers: { [q.question]: said } }, ...more };
  return JSON.parse(handle(JSON.stringify(ev), w.paths, undefined, undefined, true, w.env.ctx.toolHome, true) || "{}") as HookOut;
};

// ---- a disk that is really full

let disk: Disk | undefined;
const real = { skip: !CAN_MAKE_DISK && "needs a Mac" };
before(() => {
  if (CAN_MAKE_DISK) disk = makeDisk();
});
after(() => disk?.end());

for (const [name, mode, inFolder] of [["pause", "paused", false], ["off", "off", false], ["pause here", "paused", true], ["off here", "off", true]] as const) {
  test(`a really full disk: ${name} stops Owl, says so, and nothing is sent once space is free`, real, async () => {
    const w = await world(disk!.dir);
    const { env, paths } = w;
    assert.equal(later(paths), "runs");
    disk!.fill();
    let ok: boolean;
    let resumed: boolean;
    try {
      assert.throws(() => writeFileSync(join(paths.root, "probe"), ""), /ENOSPC/, "the disk is full");
      ok = orderMode(paths, say(env), mode, inFolder ? w.dir : undefined);
      assert.equal(here(paths), "paused");
      const said = env.lines.join("\n");
      assert.match(said, /Owl is paused everywhere, so nothing is sent/);
      assert.match(said, inFolder ? /run the command again, then type \/onepeek-owl:resume/ : /run the command again/);
      env.lines.length = 0;
      resumed = orderMode(paths, say(env), "on", undefined);
      assert.match(env.lines.join(), /stays paused/);
    } finally {
      disk!.free();
    }
    assert.deepEqual([ok, resumed], [false, false]);
    assert.equal(later(paths), "quiet");
    await send(env.ctx);
    assert.equal(insights(env), 0);
    assert.equal(await changeMode(env.ctx, say(env), "on", undefined), true);
    assert.equal(later(paths), "runs");
    await send(env.ctx);
    assert.equal(insights(env), 0, "what waited is deleted by the resume");
    await saveReady(env.ctx, ready("new", env.clock.now, boundTo(paths)!, w.mine.ref));
    await send(env.ctx);
    assert.equal(insights(env), 1, "and Owl works again");
  });
}

test("a really full disk: a No in the box removes the Yes; when that cannot be done, Owl is paused everywhere", real, async () => {
  for (const stuck of [false, true]) {
    const w = await world(disk!.dir);
    const dir = join(w.paths.root, "ask", "choices");
    const mode = (d: number, f: number): void => {
      chmodSync(dir, 0o700);
      for (const n of readdirSync(dir)) chmodSync(join(dir, n), f);
      chmodSync(dir, d);
    };
    if (stuck) mode(0o500, 0o400);
    disk!.fill();
    let said: string;
    try {
      said = answer(w, "No").systemMessage ?? "";
    } finally {
      disk!.free();
      if (stuck) mode(0o700, 0o600);
    }
    assert.match(said, stuck ? /could not be removed, so Owl is paused everywhere/ : /Your earlier Yes was removed/);
    assert.equal(later(w.paths), stuck ? "quiet" : "runs");
    await send(w.env.ctx);
    assert.equal(insights(w.env), 0);
  }
});

test("a really full disk: a No on the page removes the Yes; when that cannot be done, Owl is paused everywhere", real, async () => {
  for (const stuck of [false, true]) {
    const w = await world(disk!.dir);
    const dir = join(w.paths.root, "ask", "choices");
    const page = new ChoicesPage(w.paths, [projectOf(w.dir)!], () => w.env.clock.now);
    const at = (method: string, body?: string): unknown => page.handle({ method, path: `/${page.secret}`, host: "h", ...(body === undefined ? {} : { body }) }, "h");
    const mode = (d: number, f: number): void => {
      chmodSync(dir, 0o700);
      for (const n of readdirSync(dir)) chmodSync(join(dir, n), f);
      chmodSync(dir, d);
    };
    at("GET");
    if (stuck) mode(0o500, 0o400);
    disk!.fill();
    try {
      assert.throws(() => writeFileSync(join(w.paths.root, "probe"), ""), /ENOSPC/, "the disk is full");
      assert.throws(() => at("POST", "view=0"), stuck ? /EACCES/ : /ENOSPC/);
    } finally {
      disk!.free();
      if (stuck) mode(0o700, 0o600);
    }
    const left = choiceOf(boxOf(w.env.ctx), w.mine.key);
    assert.equal(left?.included, stuck ? true : undefined);
    assert.equal(later(w.paths), stuck ? "quiet" : "runs");
    await send(w.env.ctx);
    assert.equal(insights(w.env), 0);
  }
});

test("a No on the page that can neither be saved nor remove the Yes pauses Owl everywhere", { skip: process.getuid?.() === 0 && "root writes everywhere" }, async () => {
  const w = await world();
  const dir = join(w.paths.root, "ask", "choices");
  const page = new ChoicesPage(w.paths, [projectOf(w.dir)!], () => w.env.clock.now);
  const at = (method: string, body?: string): unknown => page.handle({ method, path: `/${page.secret}`, host: "h", ...(body === undefined ? {} : { body }) }, "h");
  at("GET");
  for (const n of readdirSync(dir)) chmodSync(join(dir, n), 0o400);
  chmodSync(dir, 0o500);
  try {
    assert.throws(() => at("POST", "view=0"));
  } finally {
    chmodSync(dir, 0o700);
  }
  assert.equal(choiceOf(boxOf(w.env.ctx), w.mine.key)?.included, true, "the Yes is stuck");
  assert.equal(later(w.paths), "quiet");
  await send(w.env.ctx);
  assert.equal(insights(w.env), 0);
});

// ---- the file itself

test("connect makes the file, resume makes it again, a disconnect leaves none, and before a connect none is needed", async () => {
  const env = await makeEnv({ connected: false });
  const { paths } = env.ctx;
  assert.equal(existsSync(runFile(paths)), false);
  notConnected("status", paths, say(env));
  assert.match(env.lines.join(), /Capture: on/);
  assert.equal(await connectViaLoopback(env, true), true);
  assert.deepEqual(runs(paths), ["running"]);
  assert.equal(readFileSync(runFile(paths), "utf8"), "");
  for (const mode of ["paused", "off"] as const) {
    assert.equal(orderMode(paths, say(env), mode, undefined), true);
    assert.deepEqual(runs(paths), []);
    assert.equal(here(paths), mode);
    assert.equal(orderMode(paths, say(env), "on", undefined), true);
    assert.deepEqual(runs(paths), ["running"]);
    assert.equal(here(paths), "on");
  }
  writeFileSync(join(paths.root, "running.left"), "");
  assert.equal(await uninstall(env.ctx, say(env)), true);
  assert.deepEqual(runs(paths), []);
});

test("an install from before this file is paused: status says what to run, and a new connect of the same account keeps it so", async () => {
  const w = await world();
  const { env, paths } = w;
  rmSync(runFile(paths));
  status(env.ctx, say(env));
  assert.match(env.lines.join("\n"), /Capture: paused/);
  assert.match(env.lines.join("\n"), /\/onepeek-owl:resume/);
  env.lines.length = 0;
  assert.equal(await connectViaLoopback(env, true, true), true);
  assert.equal(here(paths), "paused", "a pause is not lifted by signing in again");
  assert.match(env.lines.join("\n"), /\/onepeek-owl:resume/);
  assert.equal(orderMode(paths, say(env), "on", undefined), true);
  env.lines.length = 0;
  status(env.ctx, say(env));
  assert.doesNotMatch(env.lines.join("\n"), /resume/);
});

for (const saved of ["paused", "off", "damaged", "no mode"] as const) {
  test(`signing in again with the same account does not make the file while the saved mode is ${saved}`, async () => {
    const w = await world();
    const { env, paths } = w;
    if (saved === "paused" || saved === "off") assert.equal(orderMode(paths, say(env), saved, undefined), true);
    else {
      rmSync(runFile(paths));
      writeFileSync(paths.stateFile, saved === "damaged" ? "{" : "{}");
    }
    assert.equal(await connectViaLoopback(env, true, true), true);
    assert.deepEqual(runs(paths), []);
    writeFileSync(paths.stateFile, "{");
    assert.equal(here(paths), "paused", "also when the saved mode is damaged later");
    assert.equal(orderMode(paths, say(env), "on", undefined), true);
    assert.deepEqual(runs(paths), ["running"]);
    assert.equal(here(paths), "on");
  });
}

test("a pause that is saved while the same account signs in again: the file is not made", async () => {
  const w = await world();
  const { env, paths } = w;
  const fetch = env.server.fetch;
  env.ctx.fetchImpl = async (u, i) => {
    if (String(u).endsWith("/installs")) orderMode(paths, say(env), "paused", undefined);
    return fetch(u, i);
  };
  assert.equal(await connectViaLoopback(env, true, true), true);
  assert.deepEqual(runs(paths), []);
});

test("on here, while Owl is paused everywhere, says that it is", async () => {
  const w = await world();
  rmSync(runFile(w.paths));
  assert.equal(orderMode(w.paths, say(w.env), "on", w.dir), true);
  assert.equal(here(w.paths), "paused");
  assert.match(w.env.lines.join("\n"), /\/onepeek-owl:resume/);
});

test("a missing file closes every gate", async () => {
  const w = await world();
  const { env, paths } = w;
  const hook = (n: string): string | undefined => handle(JSON.stringify({ hook_event_name: n, session_id: "chat-2", cwd: w.dir, stop_hook_active: false }), paths, "/nonexistent/helper.js", undefined, false, env.ctx.toolHome, true);
  const deps = saveDeps(paths, () => env.clock.now, async () => env.ctx.master);
  assert.equal(quiet(paths), false);
  assert.ok(await deps.owner());
  assert.equal((await deps.project(w.mine.ref)).allowed, true);
  rmSync(runFile(paths));
  hook("SessionStart");
  assert.equal(hook("Stop"), undefined);
  assert.equal(onAsk({ hook_event_name: "Stop", session_id: "chat-3", cwd: w.dir, stop_hook_active: false }, paths, true), undefined);
  assert.equal(quiet(paths), true);
  assert.equal(await deps.owner(), null);
  assert.equal((await deps.project(w.mine.ref)).allowed, false);
  assert.equal(await send(env.ctx), "idle");
  assert.equal(env.server.seen.filter((s) => s.path.endsWith("/records")).length, 0);
});

test("the file goes while the helper sends: the next POST, and the same POST again, do not go", async () => {
  for (const again of [false, true]) {
    const w = await world();
    const { env, paths } = w;
    await saveReady(env.ctx, ready("old2", env.clock.now, boundTo(paths)!, w.mine.ref));
    env.ctx.saveVault({ ...env.ctx.vault(), install: { ...env.ctx.vault().install!, limits: { ...env.ctx.vault().install!.limits, max_records_per_request: 1 } } });
    const fetch = env.server.fetch;
    let posts = 0;
    env.ctx.fetchImpl = async (u, i) => {
      const r = await fetch(u, i);
      if (!String(u).endsWith("/records")) return r;
      posts++;
      rmSync(runFile(paths), { force: true });
      return again ? { status: 401, headers: { get: (n: string) => (n === "DPoP-Nonce" ? "nonce-1" : null) }, text: async () => JSON.stringify({ reason_code: "dpop_nonce_required" }) } : r;
    };
    await send(env.ctx);
    assert.equal(posts, 1);
    assert.equal(insights(env), 1, "only what was on the wire already");
  }
});

for (const mode of ["paused", "off"] as const) {
  test(`${mode}: a real kill before the mode or the order is written`, async () => {
    const w = await world();
    const { env, paths } = w;
    const { done } = start(`
      import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
      await import(${dist("src/cli/commands.js")}); // loading it opens files of its own
      for (const f of ["writeFileSync", "mkdirSync"]) fs[f] = () => { process.kill(process.pid, "SIGKILL"); for (;;); };
      syncBuiltinESMExports();
      ${command(paths, mode)}`);
    assert.equal(await done, "SIGKILL");
    assert.equal(later(paths), "quiet");
    await send(env.ctx);
    assert.equal(insights(env), 0);
    assert.equal(await changeMode(env.ctx, say(env), "on", undefined), true);
    await send(env.ctx);
    assert.equal(insights(env), 0, "the resume deletes what waited");
  });
}

test("a real kill of a resume before its last step leaves Owl paused", async () => {
  const w = await world();
  orderMode(w.paths, say(w.env), "paused", undefined);
  const { done } = start(`
    import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
    const real = fs.renameSync;
    fs.renameSync = (a, b) => { if (String(b).endsWith("/running")) { process.kill(process.pid, "SIGKILL"); for (;;); } real(a, b); };
    syncBuiltinESMExports();
    ${command(w.paths, "on")}`);
  assert.equal(await done, "SIGKILL");
  assert.equal(later(w.paths), "quiet");
  assert.equal(orderMode(w.paths, say(w.env), "paused", undefined), true);
  assert.deepEqual(runs(w.paths), [], "nothing of it stays");
});

test("a pause that comes while a resume runs wins, also when its mode cannot be saved; the resume fails and says so", async () => {
  const w = await world();
  const { env, paths } = w;
  orderMode(paths, say(env), "paused", undefined);
  env.lines.length = 0;
  let reads = 0;
  // the pause takes the file away in the middle of the resume, and can write nothing
  const racing = new Proxy(paths, { get: (t, k) => {
    if (k === "stateFile" && ++reads === 3) stopAll(t);
    return t[k as keyof Paths];
  } });
  assert.equal(orderMode(racing, say(env), "on", undefined), false);
  assert.ok(reads >= 3);
  assert.equal(here(paths), "paused");
  assert.match(env.lines.join("\n"), /stays paused/);
  assert.doesNotMatch(env.lines.join("\n"), /is now on/);
  assert.deepEqual(runs(paths), []);
});

test("a resume that overlaps a disconnect leaves no file", async () => {
  const w = await world();
  const { paths } = w;
  orderMode(paths, say(w.env), "paused", undefined);
  let reads = 0;
  const racing = new Proxy(paths, { get: (t, k) => {
    if (k === "stateFile" && ++reads === 3) writeFileSync(t.removingFile, "");
    return t[k as keyof Paths];
  } });
  orderMode(racing, say(w.env), "on", undefined);
  assert.deepEqual(runs(paths), []);
});

test("many pauses and resumes in real processes at once: none breaks, and a pause after them all holds", async () => {
  const w = await world();
  const all = Array.from({ length: 8 }, (_, i) => start(command(w.paths, i % 2 ? "on" : "paused")));
  for (const x of all) assert.equal(await x.done, "");
  assert.deepEqual(runs(w.paths).filter((n) => n !== "running"), []);
  assert.equal(later(w.paths), here(w.paths) === "on" ? "runs" : "quiet");
  const pauses = Array.from({ length: 3 }, () => start(command(w.paths, "paused")));
  for (const x of pauses) assert.equal(await x.done, "");
  assert.deepEqual(runs(w.paths), []);
  await send(w.env.ctx);
  assert.equal(insights(w.env), 0);
});

// ---- a No that is not recorded is told

const NOT_SAVED = /No .*was not saved/;

test("a No in the open box while Owl is paused, off or flagged off: told, and the Yes is removed", async () => {
  const stops: Record<string, (w: World) => void> = {
    paused: (w) => void orderMode(w.paths, say(w.env), "paused", undefined),
    off: (w) => void orderMode(w.paths, say(w.env), "off", undefined),
    "the file is gone": (w) => rmSync(runFile(w.paths)),
    flag: (w) => writeFileSync(w.paths.sharedOffFile, ""),
    "paused on the web": (w) => w.env.ctx.saveControls({ ...w.env.ctx.controls(), server_state: "paused" }),
  };
  for (const [name, stop] of Object.entries(stops)) for (const said of ["No", "rather not"]) {
    const w = await world();
    stop(w);
    const m = answer(w, said).systemMessage ?? "";
    assert.match(m, NOT_SAVED, name);
    assert.match(m, /Your earlier Yes was removed/, name);
    assert.equal(choiceOf(boxOf(w.env.ctx), w.mine.key), undefined, name);
  }
  const w = await world();
  orderMode(w.paths, say(w.env), "paused", undefined);
  assert.deepEqual(answer(w, "Yes"), {}, "a Yes says nothing and stays");
  assert.equal(choiceOf(boxOf(w.env.ctx), w.mine.key)?.included, true);
});

test("a No in the open box while the choice key cannot be read: told, and it names the page", async () => {
  const w = await world();
  const key = join(w.paths.root, "ask", "key");
  const was = readFileSync(key);
  writeFileSync(key, "short");
  const m = answer(w, "No").systemMessage ?? "";
  assert.match(m, NOT_SAVED);
  assert.match(m, /\/onepeek-owl:projects/);
  assert.deepEqual(answer(w, "Yes"), {});
  const other = { tool_input: { questions: [{ question: "Use tabs?", header: "Style", options: [] }] }, tool_response: { answers: { "Use tabs?": "No" } } };
  assert.deepEqual(answer(w, "No", other), {}, "another box is none of Owl's business");
  writeFileSync(key, was);
});

test("a No in a second box in the same chat: told; it voids no Yes, as before", async () => {
  const w = await world();
  const m = answer(w, "No", { tool_use_id: "call-2" }).systemMessage ?? "";
  assert.match(m, NOT_SAVED);
  assert.match(m, /still counts/);
  assert.match(m, /\/onepeek-owl:projects/);
  assert.equal(choiceOf(boxOf(w.env.ctx), w.mine.key)?.included, true);
  assert.deepEqual(answer(w, "Yes", { tool_use_id: "call-2" }), {});
  assert.deepEqual(answer(w, "No"), {}, "the box that counts is saved, silently");
  assert.equal(choiceOf(boxOf(w.env.ctx), w.mine.key)?.included, false);
  assert.deepEqual(answer(w, "No", { tool_use_id: "call-2" }), {}, "the project is off already");
});

test("a No about a waiting item while Owl is paused: told that it is not sent", async () => {
  const w = await world();
  orderMode(w.paths, say(w.env), "paused", undefined);
  const q = itemQuestion("Built a layer for invented carts.");
  const m = answer(w, "No", { tool_input: { questions: [q] }, tool_response: { answers: { [q.question]: "No" } } }).systemMessage ?? "";
  assert.match(m, NOT_SAVED);
  assert.match(m, /not sent/);
  assert.doesNotMatch(m, /carts/);
});

