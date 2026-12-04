// What cannot be read is never taken for a yes to send, nor for a no that deletes.
import assert from "node:assert/strict";
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { quiet } from "../../src/ask/token.js";
import { notConnected, orderMode, status } from "../../src/cli/commands.js";
import { send } from "../../src/cli/engine.js";
import { handle } from "../../src/hook/enqueue.js";
import { folderOff, markChoiceSent, offNames, projectAllowed, setChoice } from "../../src/project/choices.js";
import { folderKey } from "../../src/project/key.js";
import { boundTo, changeState, dropModes, readState, savedOn } from "../../src/state/store.js";
import { addDrafts, boxOf, includeShop, ready, saveReady } from "../helpers/draft.js";
import { connectViaLoopback, makeEnv, type Env } from "../helpers/env.js";

const say = (env: Env): { line: (s: string) => void } => ({ line: (s) => void env.lines.push(s) });
const insights = (env: Env): number => env.server.accepted.filter((r) => r.record.kind === "insights").length;
const folder = (): string => realpathSync(mkdtempSync(join(tmpdir(), "owl-bad-")));

async function world() {
  const env = await makeEnv();
  const dir = folder();
  const yes = (path: string) => {
    const c = setChoice(boxOf(env.ctx), { key: folderKey(path), name: "n" + path.slice(-6), path, kind: "folder" }, true, env.clock.now);
    markChoiceSent(boxOf(env.ctx), c);
    return c;
  };
  return { env, paths: env.ctx.paths, dir, mine: yes(dir), yes };
}
/** New work of this project, then a send. The old work is deleted first, so only the gates can hold the new one. */
async function work(w: { env: Env }, ref: string, id: string): Promise<number> {
  await send(w.env.ctx);
  await saveReady(w.env.ctx, ready(id, w.env.clock.now, boundTo(w.env.ctx.paths)!, ref));
  await send(w.env.ctx);
  return insights(w.env);
}

const BAD = ["{", "{}", "", "[]", "null", "1", '"on"', '{"global":"on"}', '{"projects":{}}', '{"global":1,"projects":{}}', '{"global":"on","projects":[]}', '{"global":"on","projects":null}', '{"global":"on","projects":"off"}', '{"global":"on","projects":{"a":1}}', '{"global":"yes","projects":{}}'];

for (const mode of ["paused", "off"] as const) for (const here of [true, false]) for (const text of BAD) test(`state.json is ${text || "empty"} after ${mode}${here ? " --here" : ""}: every gate counts it as paused`, async () => {
  const w = await world();
  const { env, paths, dir } = w;
  await saveReady(env.ctx, ready("old", env.clock.now, boundTo(paths)!, w.mine.ref));
  orderMode(paths, say(env), mode, here ? dir : undefined);
  writeFileSync(paths.stateFile, text);
  assert.equal(readState(paths.stateFile).global, "paused");
  assert.equal(savedOn(paths), false);
  assert.equal(quiet(paths), true);
  assert.equal(folderOff(paths.stateFile, dir), true);
  assert.equal(projectAllowed(boxOf(env.ctx), w.mine), false);
  assert.equal(handle(JSON.stringify({ hook_event_name: "SessionStart", session_id: "c", cwd: dir }), paths, undefined, undefined, false, env.ctx.toolHome, true), undefined);
  assert.equal(await work(w, w.mine.ref, "new"), 0);
  env.lines.length = 0;
  status(env.ctx, say(env));
  assert.match(env.lines.join("\n"), /cannot be read.*\/onepeek-owl:resume/);
  env.lines.length = 0;
  notConnected("status", paths, say(env));
  assert.match(env.lines.join("\n"), /cannot be read.*\/onepeek-owl:resume/);
});

test("the state file cannot be read at all: paused, and nothing is written over it", { skip: process.getuid?.() === 0 }, async () => {
  const w = await world();
  orderMode(w.paths, say(w.env), "off", w.dir);
  const before = readFileSync(w.paths.stateFile, "utf8");
  chmodSync(w.paths.stateFile, 0);
  assert.equal(readState(w.paths.stateFile).global, "paused");
  assert.equal(await work(w, w.mine.ref, "new"), 0);
  assert.equal(orderMode(w.paths, say(w.env), "on", undefined), false);
  chmodSync(w.paths.stateFile, 0o600);
  assert.equal(readFileSync(w.paths.stateFile, "utf8"), before);
});

test("no state file at all, as on a first connect: on", async () => {
  const w = await world();
  dropModes(w.paths.stateFile);
  assert.equal(await connectViaLoopback(w.env, true, true), true);
  assert.equal(existsSync(w.paths.stateFile), false);
  assert.equal(savedOn(w.paths), true);
  assert.equal(folderOff(w.paths.stateFile, w.dir), false);
});

test("a resume repairs a damaged file, says so, and lifts no --here stop; each folder starts when the person says so in it", async () => {
  const w = await world();
  const { env, paths, dir } = w;
  const other = w.yes(folder());
  mkdirSync(join(dir, "sub"));
  orderMode(paths, say(env), "off", join(dir, "sub"));
  const there = folder();
  const stopped = w.yes(there);
  orderMode(paths, say(env), "paused", there);
  writeFileSync(paths.stateFile, "{");
  env.lines.length = 0;
  assert.equal(orderMode(paths, say(env), "on", undefined), true);
  assert.match(env.lines.join("\n"), /no longer knows which folders.*\/onepeek-owl:resume here/);
  assert.equal(readState(paths.stateFile).global, "on");
  for (const c of [w.mine, other, stopped]) assert.equal(projectAllowed(boxOf(env.ctx), c), false);
  assert.equal(await work(w, stopped.ref, "a"), 0);
  assert.equal(await work(w, w.mine.ref, "b"), 0);
  env.lines.length = 0;
  status(env.ctx, say(env));
  assert.match(env.lines.join("\n"), /Every folder stays paused/);
  // a second resume lifts nothing either
  orderMode(paths, say(env), "on", undefined);
  assert.equal(projectAllowed(boxOf(env.ctx), stopped), false);
  assert.equal(orderMode(paths, say(env), "on", dir), true);
  assert.equal(projectAllowed(boxOf(env.ctx), w.mine), true);
  assert.equal(folderOff(paths.stateFile, join(dir, "sub")), true, "a stop that was saved with its name stays");
  for (const c of [other, stopped]) assert.equal(projectAllowed(boxOf(env.ctx), c), false);
  const names = offNames(boxOf(env.ctx))!;
  for (const n of ["sub", other.name, stopped.name]) assert.ok(names.includes(n), `${n} is left out`);
  assert.ok(!names.includes(w.mine.name));
  assert.equal(await work(w, w.mine.ref, "c"), 1);
  assert.equal(await work(w, other.ref, "d"), 1);
  // pausing it again counts
  orderMode(paths, say(env), "paused", dir);
  assert.equal(projectAllowed(boxOf(env.ctx), w.mine), false);
});

test("pause, off or a --here command on a damaged file lifts nothing", async () => {
  for (const [mode, here] of [["paused", false], ["off", false], ["off", true], ["on", true]] as const) {
    const w = await world();
    const there = w.yes(folder());
    orderMode(w.paths, say(w.env), "off", there.path);
    writeFileSync(w.paths.stateFile, "{}");
    orderMode(w.paths, say(w.env), mode, here ? w.dir : undefined);
    assert.notEqual(readState(w.paths.stateFile).global, "on", mode);
    orderMode(w.paths, say(w.env), "on", undefined);
    assert.equal(projectAllowed(boxOf(w.env.ctx), there), false, mode);
    assert.equal(projectAllowed(boxOf(w.env.ctx), w.mine), mode === "on");
  }
});

test("signing in again over a damaged file starts nothing and says what to do", async () => {
  const w = await world();
  writeFileSync(w.paths.stateFile, "{}");
  w.env.lines.length = 0;
  assert.equal(await connectViaLoopback(w.env, true, true), true);
  assert.equal(readState(w.paths.stateFile).global, "paused");
  assert.match(w.env.lines.join("\n"), /\/onepeek-owl:resume/);
});

test("the state file is on the disk before it gets its name", async () => {
  const w = await world();
  const real = { fsyncSync: fs.fsyncSync, renameSync: fs.renameSync };
  const steps: string[] = [];
  fs.fsyncSync = (fd) => (steps.push("fsync"), real.fsyncSync(fd));
  fs.renameSync = (a, b) => (b === w.paths.stateFile && steps.push("rename"), real.renameSync(a, b));
  syncBuiltinESMExports();
  try {
    changeState(w.paths.stateFile, (s) => void (s.notice_shown = true));
  } finally {
    Object.assign(fs, real);
    syncBuiltinESMExports();
  }
  assert.deepEqual(steps.slice(0, 2), ["fsync", "rename"]);
});

/** Runs a send in which the n-th read under `under` fails. How many reads there were. */
async function failing(env: Env, under: string, bad: number): Promise<number> {
  const real = { readdirSync: fs.readdirSync, readFileSync: fs.readFileSync };
  let n = 0;
  for (const f of ["readdirSync", "readFileSync"] as const) {
    (fs as unknown as Record<string, unknown>)[f] = (p: unknown, ...more: unknown[]) => {
      if (String(p).startsWith(under) && n++ === bad) throw Object.assign(new Error("EIO"), { code: "EIO" });
      return (real[f] as (...a: unknown[]) => unknown)(p, ...more);
    };
  }
  syncBuiltinESMExports();
  try {
    await send(env.ctx);
  } catch {
    // told by what is left
  } finally {
    Object.assign(fs, real);
    syncBuiltinESMExports();
  }
  return n;
}

for (const what of ["ask/choices", "ask/binding.json", "ask/key", "state.json"]) {
  test(`one failed read of ${what} loses no good insight`, async () => {
    for (let bad = 0; ; bad++) {
      const env = await makeEnv();
      includeShop(env.ctx);
      await addDrafts(env.ctx, ["one"]);
      writeFileSync(env.ctx.paths.stateFile, '{"global":"on","projects":{},"notice_shown":true}');
      const reads = await failing(env, join(env.ctx.paths.root, what), bad);
      await send(env.ctx);
      await send(env.ctx);
      assert.equal(insights(env), 1, `read ${bad}`);
      if (reads <= bad) break;
      assert.ok(bad < 100);
    }
  });

  for (const again of [false, true]) test(`one failed read of ${what} sends nothing of a Yes that ended${again ? ", also after a new Yes" : ""}`, async () => {
    for (let bad = 0; ; bad++) {
      const env = await makeEnv();
      const c = includeShop(env.ctx);
      await addDrafts(env.ctx, ["one"]);
      let last = setChoice(boxOf(env.ctx), c, false, env.clock.now);
      if (again) last = setChoice(boxOf(env.ctx), c, true, env.clock.now);
      markChoiceSent(boxOf(env.ctx), last);
      writeFileSync(env.ctx.paths.stateFile, '{"global":"on","projects":{},"notice_shown":true}');
      const reads = await failing(env, join(env.ctx.paths.root, what), bad);
      await send(env.ctx);
      assert.equal(insights(env), 0, `read ${bad}`);
      if (reads <= bad) break;
      assert.ok(bad < 100);
    }
  });
}
