// An order to delete what waits (pause, off, off here, a No) is never lost: not by a busy helper, a crash, a resume or a disk
// that refuses. Until it is carried out nothing is sent.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { changeMode, connect, orderMode, status } from "../../src/cli/commands.js";
import { runMode } from "../../src/cli/cli.js";
import { openCtx } from "../../src/cli/ctx.js";
import { send } from "../../src/cli/engine.js";
import { sweepDrafts } from "../../src/cli/engine.js";
import { folderKey } from "../../src/project/key.js";
import { allChoices, choiceOf, folderOff, markChoiceSent, setChoice, yesOf, type Choice } from "../../src/project/choices.js";
import { onAsk, type HookOut } from "../../src/hook/ask.js";
import { handle } from "../../src/hook/enqueue.js";
import { Box, boundTo, changeState, dropModes, readOrder, readState } from "../../src/state/store.js";
import { boxOf, idOf, ready, saveReady, SHOP } from "../helpers/draft.js";
import { fakeBrowser, freePort, makeEnv, NO_OS_STORE, type Env } from "../helpers/env.js";
import { projectOf } from "../../src/project/key.js";
import { projectQuestion } from "../../src/project/question.js";
import { repoRoot, SYS_PATH } from "../helpers/paths.js";
import { writeState } from "../helpers/state.js";

const SOON = 250;
const say = (env: Env): { line: (s: string) => void } => ({ line: (s) => void env.lines.push(s) });
const hold = (env: Env): void => writeFileSync(env.ctx.paths.lockFile, `${process.pid}-abcdef`);
const free = (env: Env): void => rmSync(env.ctx.paths.lockFile, { force: true });
const ordersAt = (env: Env): string => join(env.ctx.paths.root, "orders");
const orders = (env: Env): string[] => (existsSync(ordersAt(env)) ? readdirSync(ordersAt(env)) : []);
/** What reached the server since the world was made, as record kinds. */
const sentKinds = (env: Env): string[] => env.server.accepted.map((r) => r.record.kind);
const posts = (env: Env): number => env.server.seen.filter((s) => s.path.endsWith("/records")).length;
const sealed = async (env: Env): Promise<string[]> => [...(await env.ctx.drafts.list(boundTo(env.ctx.paths)!)).map((d) => d.id), ...env.ctx.spool.items().filter((i) => i.draft && i.state !== "sent").map((i) => i.id)].sort();

interface World {
  env: Env;
  dir: string;
  here: Choice;
}
/** Old work of one project: a ready answer, and one that is in the spool already. The project is a real folder. */
async function world(): Promise<World> {
  const env = await makeEnv();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-order-")));
  const here = setChoice(boxOf(env.ctx), { key: folderKey(dir), name: "here", path: dir, kind: "folder" }, true, env.clock.now);
  markChoiceSent(boxOf(env.ctx), here);
  await saveReady(env.ctx, ready("old", env.clock.now, boundTo(env.ctx.paths)!, here.ref));
  return { env, dir, here };
}
const ways = { paused: "paused", off: "off", "off here": "off" } as const;
type Way = keyof typeof ways;
const cwdOf = (w: World, way: Way): string | undefined => (way === "off here" ? w.dir : undefined);
const order = (w: World, way: Way): Promise<boolean> => changeMode(w.env.ctx, say(w.env), ways[way], cwdOf(w, way), SOON);
const resume = (w: World, way: Way): Promise<boolean> => changeMode(w.env.ctx, say(w.env), "on", cwdOf(w, way), SOON);

for (const way of Object.keys(ways) as Way[]) {
  test(`${way} while the helper is busy, then resume: the old work is deleted, not sent`, async () => {
    const w = await world();
    hold(w.env);
    const ok = await order(w, way);
    await resume(w, way);
    free(w.env);
    await send(w.env.ctx);
    assert.deepEqual(sentKinds(w.env), [], "nothing was sent");
    assert.deepEqual(await sealed(w.env), []);
    assert.deepEqual(orders(w.env), []);
    assert.equal(ok, false);
    assert.match(w.env.lines.join(), /could not be deleted now\. Nothing is sent before/);
  });

  test(`${way}: killed after the order is saved and before the delete`, async () => {
    const w = await world();
    const { env } = w;
    hold(env);
    const at = (f: string): string => JSON.stringify(join(repoRoot(), "dist", f));
    const home = mkdtempSync(join(tmpdir(), "owl-order-home-"));
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
      import { openCtx } from ${at("src/cli/ctx.js")};
      import { changeMode } from ${at("src/cli/commands.js")};
      import { NO_OS_STORE } from ${at("tests/helpers/env.js")};
      const ctx = await openCtx({ paths: ${JSON.stringify(env.ctx.paths)}, ...NO_OS_STORE });
      await changeMode(ctx, { line() {} }, ${JSON.stringify(ways[way])}, ${JSON.stringify(cwdOf(w, way))});
    `], { env: { PATH: SYS_PATH, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: home }, stdio: "ignore" });
    const gone = new Promise((r) => child.once("exit", r));
    for (let n = 0; n < 100 && !existsSync(env.ctx.paths.stateFile); n++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 300)); // it waits for the lock now
    child.kill("SIGKILL");
    await gone;
    const st = readState(env.ctx.paths.stateFile);
    assert.ok(st.global !== "on" || Object.keys(st.projects).length > 0);
    await resume(w, way);
    free(env);
    await send(env.ctx);
    assert.deepEqual(sentKinds(env), []);
    assert.deepEqual(await sealed(env), []);
  });

  test(`${way}: a crash in the middle of the delete`, async () => {
    const w = await world();
    const { env } = w;
    // one piece of old work is in the spool, another still in the list
    env.server.failNext = { status: 503 };
    await send(env.ctx);
    env.clock.now += 3_600_000;
    await saveReady(env.ctx, ready("old2", env.clock.now, boundTo(env.ctx.paths)!, w.here.ref));
    const { drafts } = env.ctx;
    const real = drafts.deleteAll.bind(drafts);
    drafts.deleteAll = () => Promise.reject(new Error("killed"));
    assert.equal(await order(w, way), false);
    await resume(w, way);
    const n = posts(env);
    assert.equal(await send(env.ctx), "wait");
    assert.equal(posts(env), n);
    drafts.deleteAll = real;
    await send(env.ctx);
    assert.deepEqual(sentKinds(env).filter((k) => k === "insights"), []);
    assert.deepEqual(await sealed(env), []);
    assert.deepEqual(orders(env), []);
  });

  test(`${way}: cut off between the spool and the order's end, the spool is still cleared`, async () => {
    const w = await world();
    const { env } = w;
    env.server.failNext = { status: 503 };
    await send(env.ctx);
    env.clock.now += 3_600_000;
    const { spool } = env.ctx;
    const real = spool.forget.bind(spool);
    spool.forget = () => {
      throw new Error("killed");
    };
    await order(w, way).catch(() => undefined);
    spool.forget = real;
    await resume(w, way);
    await send(env.ctx);
    assert.deepEqual(sentKinds(env).filter((k) => k === "insights"), []);
    assert.deepEqual(await sealed(env), []);
  });

  test(`${way}: the order cannot be written: told, failed, and nothing is sent, also after a resume`, async () => {
    const w = await world();
    const { env } = w;
    writeFileSync(ordersAt(env), "in the way");
    assert.equal(await order(w, way), false);
    assert.match(env.lines.join(), /could not save/);
    assert.equal(await send(env.ctx), "idle");
    assert.equal(await resume(w, way), false);
    await send(env.ctx);
    assert.equal(posts(env), 0);
    assert.deepEqual(sentKinds(env), []);
    // the disk is well again: a resume deletes first
    rmSync(ordersAt(env));
    assert.notEqual(readState(env.ctx.paths.stateFile).global, "on");
    assert.equal(await changeMode(env.ctx, say(env), "on", undefined, SOON), true);
    if (way === "off here") await resume(w, way);
    await send(env.ctx);
    assert.deepEqual(sentKinds(env), []);
    assert.deepEqual(await sealed(env), []);
  });

  test(`${way} during a send: the next POST does not go`, async () => {
    const w = await world();
    const { env } = w;
    await saveReady(env.ctx, ready("old2", env.clock.now, boundTo(env.ctx.paths)!, w.here.ref));
    env.ctx.saveVault({ ...env.ctx.vault(), install: { ...env.ctx.vault().install!, limits: { ...env.ctx.vault().install!.limits, max_records_per_request: 1 } } });
    const real = env.server.fetch;
    let asked: Promise<boolean> | undefined;
    env.ctx.fetchImpl = async (u, i) => {
      const r = await real(u, i);
      // the first answer is on its way back: the person stops Owl and takes it back at once
      if (String(u).endsWith("/records") && r.status === 200 && !asked) {
        asked = order(w, way).then(() => resume(w, way));
        await asked;
      }
      return r;
    };
    await send(env.ctx);
    assert.deepEqual(sentKinds(env), ["insights"], "only what was on the wire already");
    assert.deepEqual(await sealed(env), []);
  });
}

test("a POST that is about to go is stopped by an order alone, whatever the mode says by then", async () => {
  const w = await world();
  const { env } = w;
  const real = env.server.fetch;
  let did = false;
  env.ctx.fetchImpl = async (u, i) => {
    const r = await real(u, i);
    if (String(u).endsWith("/records") && !did) {
      did = true; // the server asked for its nonce or refused: the same POST would be repeated now
      await order(w, "paused");
      await resume(w, "paused");
      return { status: 401, headers: { get: (n: string) => (n === "DPoP-Nonce" ? "nonce-1" : null) }, text: async () => JSON.stringify({ reason_code: "dpop_nonce_required" }) };
    }
    return r;
  };
  env.server.fetch = real;
  const before = env.server.accepted.length;
  env.server.failNext = { status: 503 };
  await send(env.ctx);
  assert.equal(env.server.accepted.length, before);
  assert.equal(posts(env), 1);
  assert.deepEqual(await sealed(env), []);
});

test("two orders at once: neither is lost", async () => {
  const w = await world();
  const { env } = w;
  const other = realpathSync(mkdtempSync(join(tmpdir(), "owl-order-")));
  const c = setChoice(boxOf(env.ctx), { key: folderKey(other), name: "other", path: other, kind: "folder" }, true, env.clock.now);
  markChoiceSent(boxOf(env.ctx), c);
  await saveReady(env.ctx, ready("oth", env.clock.now, boundTo(env.ctx.paths)!, c.ref), ready("shop", env.clock.now, boundTo(env.ctx.paths)!, choiceOf(boxOf(env.ctx), SHOP.key)!.ref));
  hold(env);
  await Promise.all([w.dir, other].map((d) => changeMode(env.ctx, say(env), "off", d, SOON)));
  await Promise.all([w.dir, other].map((d) => changeMode(env.ctx, say(env), "on", d, SOON)));
  free(env);
  await send(env.ctx);
  assert.deepEqual(env.server.accepted.length, 1, "only the project that was never off");
  assert.deepEqual(await sealed(env), []);
});

test("an order means the old owner's work, also after a new connect: the new account's work stays", async () => {
  const w = await world();
  const { env } = w;
  const old = boundTo(env.ctx.paths)!;
  hold(env);
  await order(w, "paused");
  free(env);
  const real = env.ctx.drafts.deleteAll.bind(env.ctx.drafts);
  env.ctx.drafts.deleteAll = () => Promise.reject(new Error("busy"));
  env.server.accountEmail = "other@example.test";
  env.server.accountRef = "acct-2";
  env.server.installId = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  env.server.registerVersion = undefined;
  const port = await freePort();
  assert.ok((await connect(env.ctx, say(env), { reset: true, port, timeoutMs: 8000, openUrl: fakeBrowser(port, (st) => `code=CODE&state=${st}`).open })).ok);
  assert.ok(orders(env).length > 0);
  env.ctx.drafts.deleteAll = real;
  const who = boundTo(env.ctx.paths)!;
  assert.notEqual(who.accountId, old.accountId);
  await env.ctx.drafts.change(who, (c) => void c.ready.push(ready("new", env.clock.now, who, "p")));
  await send(env.ctx); // consent version is not known yet: nothing goes, but the order is carried out
  assert.deepEqual(orders(env), []);
  assert.deepEqual((await env.ctx.drafts.list(old)).map((d) => d.id), []);
  assert.deepEqual(env.server.accepted, []);
  assert.deepEqual((await env.ctx.drafts.list(who)).map((d) => d.id), [idOf("new")]);
});

test("an order that cannot be read stops sending; a damaged one counts for everything that waits", async () => {
  const w = await world();
  mkdirSync(join(ordersAt(w.env), "aa.json"), { recursive: true });
  assert.equal(await send(w.env.ctx), "wait");
  rmSync(join(ordersAt(w.env), "aa.json"), { recursive: true });
  writeFileSync(join(ordersAt(w.env), "aa.json"), "{broken");
  await send(w.env.ctx);
  assert.deepEqual(sentKinds(w.env), []);
  assert.deepEqual(await sealed(w.env), []);
});

test("an order holds no text, name or path", async () => {
  const w = await world();
  hold(w.env);
  await order(w, "off here");
  free(w.env);
  const all = orders(w.env).map((n) => readFileSync(join(ordersAt(w.env), n), "utf8")).join();
  assert.ok(all.includes(w.here.ref));
  assert.equal(all.includes(w.dir) || all.includes("invented"), false);
});

test("a paused or stopped device still deletes: the helper carries the order out", async () => {
  const w = await world();
  hold(w.env);
  await order(w, "paused");
  free(w.env);
  assert.equal(await send(w.env.ctx), "idle");
  assert.deepEqual(await sealed(w.env), []);
  assert.deepEqual(orders(w.env), []);
});

test("a disconnect ends every order", async () => {
  const w = await world();
  const { env } = w;
  hold(env);
  await order(w, "paused");
  free(env);
  const { uninstall } = await import("../../src/cli/commands.js");
  const fresh = await openCtx({ paths: env.ctx.paths, fetchImpl: env.server.fetch, ...NO_OS_STORE });
  assert.ok(await uninstall(fresh, say(env)));
  assert.deepEqual(readdirSync(env.ctx.paths.root), ["disconnected"]);
});

test("the command saves its order and mode before it waits for the lock or the key store", async () => {
  for (const open of [async () => ({ ok: false as const }), async () => Promise.reject(new Error("key store locked"))]) {
    const w = await world();
    const { env } = w;
    assert.equal(await runMode(env.ctx.paths, say(env), "paused", undefined, open), 1);
    assert.match(env.lines.join(), /could not be deleted now/);
    assert.equal(readState(env.ctx.paths.stateFile).global, "paused");
    assert.equal(await runMode(env.ctx.paths, say(env), "on", undefined, open), 0);
    await send(env.ctx);
    assert.deepEqual(sentKinds(env), []);
    assert.deepEqual(await sealed(env), []);
  }
});

test("a consent No also clears the spool, before a later Yes could send it", async () => {
  const w = await world();
  const { env } = w;
  const { saveOrder } = await import("../../src/state/store.js");
  // cut off right after the order, before the binding says no
  env.server.failNext = { status: 503 };
  await send(env.ctx);
  env.clock.now += 3_600_000;
  const who = boundTo(env.ctx.paths)!;
  saveOrder(env.ctx.paths, { installId: who.installId, accountId: who.accountId, reason: "consent_off" });
  await send(env.ctx);
  assert.ok(!sentKinds(env).includes("insights")); // a content-free question may go
  assert.deepEqual(await sealed(env), []);
});

test("revoked: what waits is deleted later when the list is busy, though nothing is ever sent again", async () => {
  const w = await world();
  const { env } = w;
  env.server.revoked = true;
  await env.add("b");
  const real = env.ctx.drafts.deleteAll.bind(env.ctx.drafts);
  env.ctx.drafts.deleteAll = () => Promise.reject(new Error("busy"));
  await send(env.ctx);
  assert.equal(env.ctx.controls().blocked, "revoked");
  assert.ok(orders(env).length > 0);
  env.ctx.drafts.deleteAll = real;
  assert.equal(await send(env.ctx), "stopped");
  assert.deepEqual(orders(env), []);
});

test("a connect that is cut off after the old account is forgotten still has its order", async () => {
  const w = await world();
  const { env } = w;
  env.server.accountRef = "acct-2";
  const old = boundTo(env.ctx.paths)!;
  env.ctx.saveVault = () => {
    throw new Error("killed");
  };
  const port = await freePort();
  await connect(env.ctx, say(env), { reset: true, port, timeoutMs: 8000, holdMs: 50, openUrl: fakeBrowser(port, (st) => `code=CODE&state=${st}`).open }).catch(() => undefined);
  const { orderFiles, readOrder } = await import("../../src/state/store.js");
  assert.equal(readOrder(orderFiles(env.ctx.paths)[0]!)?.accountId, old.accountId);
});

test("an order with any bad project in it is damaged: all work of the connected person is deleted", async () => {
  const { installId, accountId } = boundTo((await world()).env.ctx.paths)!;
  for (const projects of [[1], [null], [""], [], "here", {}, null, "good and bad"] as unknown[]) {
    const w = await world();
    const o = { installId, accountId, reason: "project_off", projects: projects === "good and bad" ? [choiceOf(boxOf(w.env.ctx), SHOP.key)!.ref, 1] : projects };
    mkdirSync(ordersAt(w.env), { recursive: true });
    writeFileSync(join(ordersAt(w.env), "aa.json"), JSON.stringify(o));
    await send(w.env.ctx);
    assert.deepEqual(sentKinds(w.env), [], JSON.stringify(projects));
    assert.deepEqual(await sealed(w.env), [], JSON.stringify(projects));
    assert.deepEqual(orders(w.env), [], "and it is carried out");
  }
});

// ---- two mode commands at once

/** A real process that runs these mode commands, each as its own command, when `go` is there. */
function modeProc(w: World, go: string, calls: [string, string | undefined][]): { up: Promise<void>; said: Promise<string> } {
  const home = mkdtempSync(join(tmpdir(), "owl-mode-home-"));
  const at = (f: string): string => JSON.stringify(join(repoRoot(), "dist", f));
  const p = spawn(process.execPath, ["--input-type=module", "-e", `
    import { existsSync } from "node:fs";
    import { orderMode } from ${at("src/cli/commands.js")};
    process.stdout.write("up ");
    while (!existsSync(${JSON.stringify(go)})) {}
    for (const [mode, cwd] of ${JSON.stringify(calls.map(([m, c]) => [m, c ?? null]))}) process.stdout.write(orderMode(${JSON.stringify(w.env.ctx.paths)}, { line() {} }, mode, cwd ?? undefined) ? "ok " : "failed ");
  `], { env: { PATH: SYS_PATH, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: home }, stdio: ["ignore", "pipe", "ignore"] });
  let o = "";
  let ready: () => void;
  const up = new Promise<void>((r) => (ready = r));
  p.stdout.on("data", (b: Buffer) => {
    o += b.toString();
    ready();
  });
  return { up, said: new Promise((r) => p.once("close", () => r(o))) };
}

test("pause and off --here in two real processes at the same moment: neither is lost", async () => {
  const w = await world();
  const { paths } = w.env.ctx;
  // as an earlier build left it
  const before = { global: "on", projects: { "0badcafe": "off" }, notice_shown: true };
  for (let round = 0; round < 12; round++) {
    writeFileSync(paths.stateFile, JSON.stringify(before));
    const go = join(mkdtempSync(join(tmpdir(), "owl-mode-go-")), "go");
    const a = modeProc(w, go, [["off", w.dir]]);
    const b = modeProc(w, go, [["paused", undefined]]);
    await Promise.all([a.up, b.up]);
    writeFileSync(go, "");
    assert.deepEqual(await Promise.all([a.said, b.said]), ["up ok ", "up ok "]);
    const st = readState(paths.stateFile);
    assert.equal(st.global, "paused", `round ${round}`);
    assert.deepEqual([st.projects["0badcafe"], Object.keys(st.projects).length > 1, st.notice_shown], ["off", true, true], `round ${round}: what was there before stays`);
    assert.deepEqual(readdirSync(paths.root).filter((n) => n.startsWith("state.json.")), [], "no lock stays");
  }
});

test("many mode commands in many real processes: every one of them counts", async () => {
  const w = await world();
  const go = join(mkdtempSync(join(tmpdir(), "owl-mode-go-")), "go");
  const dirs = Array.from({ length: 12 }, () => realpathSync(mkdtempSync(join(tmpdir(), "owl-mode-"))));
  const runs = [0, 1, 2, 3].map((i) => modeProc(w, go, dirs.slice(i * 3, i * 3 + 3).map((d) => ["off", d])));
  await Promise.all(runs.map((r) => r.up));
  writeFileSync(go, "");
  assert.deepEqual(await Promise.all(runs.map((r) => r.said)), Array(4).fill("up ok ok ok "));
  const { stateFile } = w.env.ctx.paths;
  for (const d of dirs) assert.ok(folderOff(stateFile, d), d);
});

test("the lock of the modes: a dead owner's is broken, a live one's makes the command fail and say so", async () => {
  const w = await world();
  const { paths } = w.env.ctx;
  const lock = `${paths.stateFile}.lock`;
  const dead = spawn(process.execPath, ["-e", ""]);
  await new Promise((r) => dead.once("exit", r));
  writeFileSync(lock, `${dead.pid}-aa`);
  assert.equal(orderMode(paths, say(w.env), "paused", undefined), true);
  assert.equal(readState(paths.stateFile).global, "paused");
  assert.equal(existsSync(lock), false);
  orderMode(paths, say(w.env), "on", undefined);
  writeFileSync(lock, `${process.pid}-bb`);
  w.env.lines.length = 0;
  const t = Date.now();
  assert.equal(orderMode(paths, say(w.env), "paused", undefined), false);
  assert.ok(Date.now() - t < 15_000, "a bounded wait");
  assert.match(w.env.lines.join(), /Capture is paused, but Owl could not finish the change. Owl is paused everywhere/);
  assert.equal(readState(paths.stateFile).global, "paused", "fails closed");
  assert.equal(readFileSync(lock, "utf8"), `${process.pid}-bb`, "another's lock is left alone");
  // the long lock of a send does not matter
  rmSync(lock);
  hold(w.env);
  assert.equal(orderMode(paths, say(w.env), "paused", undefined), true);
  free(w.env);
});

test("a command that lost its lock writes nothing", async () => {
  const w = await world();
  const { stateFile } = w.env.ctx.paths;
  const lock = `${stateFile}.lock`;
  writeState(stateFile, { global: "on", projects: {}, notice_shown: true });
  assert.throws(() => changeState(stateFile, (st) => {
    st.global = "paused";
    writeFileSync(lock, "1-other"); // broken as stale, and taken by another command
  }));
  assert.equal(readState(stateFile).global, "on");
  assert.equal(readFileSync(lock, "utf8"), "1-other");
});

test("a state file that cannot be read is not written over", { skip: process.getuid?.() === 0 && "root reads everything" }, async () => {
  const w = await world();
  const { stateFile } = w.env.ctx.paths;
  writeState(stateFile, { global: "off", projects: { "0badcafe": "off" }, notice_shown: true });
  const before = readFileSync(stateFile, "utf8");
  chmodSync(stateFile, 0);
  assert.throws(() => changeState(stateFile, (st) => void (st.global = "paused")));
  chmodSync(stateFile, 0o600);
  assert.equal(readFileSync(stateFile, "utf8"), before);
  assert.equal(existsSync(`${stateFile}.lock`), false);
});

test("a crash while a lock was being broken delays the next command, and does not make it fail", async () => {
  const w = await world();
  const { paths } = w.env.ctx;
  const dead = spawn(process.execPath, ["-e", ""]);
  await new Promise((r) => dead.once("exit", r));
  const lock = `${paths.stateFile}.lock`;
  for (const f of [lock, `${lock}.break`]) writeFileSync(f, `${dead.pid}-aa`); // both died this moment
  assert.equal(orderMode(paths, say(w.env), "paused", undefined), true, w.env.lines.join());
  assert.equal(readState(paths.stateFile).global, "paused");
  assert.deepEqual(readdirSync(paths.root).filter((n) => n.startsWith("state.json.")), []);
});

// ---- a No in the question box

interface Asked {
  env: Env;
  dir: string;
  ref: string;
  say: (answer: string) => void;
}
/** The box is open in a chat; meanwhile the person chose on the page (`page`), and work of that Yes waits. */
async function asked(page: boolean | undefined): Promise<Asked> {
  const env = await makeEnv();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-box-no-")));
  const p = projectOf(dir)!;
  const q = projectQuestion(p);
  const at = (name: string, more: object = {}): unknown => onAsk({ hook_event_name: name, session_id: "chat-1", cwd: dir, ...more }, env.ctx.paths, true, env.clock.now);
  const call = { tool_name: "AskUserQuestion", tool_use_id: "call-1", tool_input: { questions: [q] } };
  at("SessionStart");
  at("PreToolUse", call);
  let ref = "";
  if (page !== undefined) {
    const c = setChoice(boxOf(env.ctx), p, page, env.clock.now);
    markChoiceSent(boxOf(env.ctx), c);
    ref = c.ref;
    if (page) await saveReady(env.ctx, ready("old", env.clock.now, boundTo(env.ctx.paths)!, ref));
  }
  return { env, dir, ref, say: (answer) => void at("PostToolUse", { ...call, tool_response: { questions: [q], answers: { [q.question]: answer } } }) };
}
const insights = (env: Env): number => env.server.accepted.filter((r) => JSON.stringify(r).includes("versioning cache")).length;

for (const said of ["No", "rather not"]) {
  test(`${said} in the box over an earlier Yes is an order too, also while the helper is busy and before a new Yes`, async () => {
    const a = await asked(true);
    const { env } = a;
    const who = boundTo(env.ctx.paths)!;
    hold(env);
    a.say(said);
    assert.equal(orders(env).length, 1);
    assert.deepEqual(readOrder(join(ordersAt(env), orders(env)[0]!)), { installId: who.installId, accountId: who.accountId, reason: "project_off", projects: [a.ref] });
    const p = projectOf(a.dir)!;
    assert.equal(choiceOf(boxOf(env.ctx), p.key)?.included, false);
    setChoice(boxOf(env.ctx), p, true, env.clock.now);
    free(env);
    await send(env.ctx);
    assert.equal(insights(env), 0);
    assert.deepEqual(await sealed(env), []);
    assert.deepEqual(orders(env), []);
  });
}

test("a No in the box with no Yes before it, and a Yes, are no order", async () => {
  for (const [page, said] of [[undefined, "No"], [false, "No"], [undefined, "Yes"], [true, "Yes"]] as const) {
    const a = await asked(page);
    a.say(said);
    assert.deepEqual(orders(a.env), [], `${String(page)} ${said}`);
  }
});

test("a No in the box whose order cannot be saved still stands, and nothing of that project is sent", async () => {
  const a = await asked(true);
  const { env } = a;
  writeFileSync(ordersAt(env), ""); // a file where the folder should be
  a.say("No");
  assert.equal(choiceOf(boxOf(env.ctx), projectOf(a.dir)!.key)?.included, false);
  await send(env.ctx);
  rmSync(ordersAt(env));
  await send(env.ctx);
  assert.ok(posts(env) > 0, "sending itself works");
  assert.equal(insights(env), 0);
});

test("a No in the box that overlaps a disconnect leaves no order behind", async () => {
  const a = await asked(true);
  const { paths } = a.env.ctx;
  const real = Box.prototype.write;
  Box.prototype.write = function (rel, body) {
    Box.prototype.write = real;
    writeFileSync(paths.disconnectedFile, "1");
    real.call(this, rel, body);
  };
  try {
    a.say("No");
  } finally {
    Box.prototype.write = real;
  }
  assert.deepEqual([orders(a.env), existsSync(join(paths.root, "ask"))], [[], false]);
});

test("off here that overlaps a disconnect, which takes its lock away, leaves no sealed name and no order", async () => {
  const w = await world();
  const { paths } = w.env.ctx;
  const real = Box.prototype.write;
  Box.prototype.write = function (rel, body) {
    Box.prototype.write = real;
    writeFileSync(paths.disconnectedFile, "1");
    dropModes(paths.stateFile);
    real.call(this, rel, body);
  };
  try {
    assert.equal(orderMode(paths, say(w.env), "off", w.dir), false);
  } finally {
    Box.prototype.write = real;
  }
  assert.deepEqual([existsSync(join(paths.root, "ask")), existsSync(paths.stateFile), orders(w.env)], [false, false, []]);
});

// ---- a No in the box, or a mode, on a disk that refuses

const root = { skip: process.getuid?.() === 0 && "root writes everywhere" };
/** An open box over an earlier Yes, where the disk may refuse from before the box is shown. `say`: what the hook prints. */
async function full(refuse: (askRoot: string) => () => void, before = false): Promise<{ env: Env; dir: string; ref: string; other: Choice; say: (answer: string) => HookOut; end: () => void }> {
  const env = await makeEnv();
  const { paths } = env.ctx;
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-full-")));
  const q = projectQuestion(projectOf(dir)!);
  const call = { session_id: "chat-1", cwd: dir, tool_name: "AskUserQuestion", tool_use_id: "call-1", tool_input: { questions: [q] } };
  onAsk({ hook_event_name: "SessionStart", session_id: "chat-1", cwd: dir }, paths, true, env.clock.now);
  const c = setChoice(boxOf(env.ctx), projectOf(dir)!, true, env.clock.now);
  markChoiceSent(boxOf(env.ctx), c);
  const other = setChoice(boxOf(env.ctx), { key: "other", name: "other", path: "/work/other", kind: "folder" }, true, env.clock.now);
  await saveReady(env.ctx, ready("old", env.clock.now, boundTo(paths)!, c.ref));
  const hook = (name: string, more: object = {}): HookOut => JSON.parse(handle(JSON.stringify({ ...call, hook_event_name: name, ...more }), paths, undefined, undefined, true, env.ctx.toolHome, true) || "{}") as HookOut;
  let end = (): void => undefined;
  if (before) end = refuse(join(paths.root, "ask"));
  try {
    hook("PreToolUse");
  } catch {
    assert.ok(before);
  }
  if (!before) end = refuse(join(paths.root, "ask"));
  return { env, dir, ref: c.ref, other, end, say: (answer) => hook("PostToolUse", { tool_response: { questions: [q], answers: { [q.question]: answer } } }) };
}
const shut = (mode: number) => (ask: string) => {
  const dirs = [ask, ...readdirSync(ask, { recursive: true, withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(e.parentPath, e.name))];
  for (const d of dirs.reverse()) chmodSync(d, mode);
  return (): void => dirs.reverse().forEach((d) => chmodSync(d, 0o700));
};
/** Nothing new can be written to the disk; what is there can be removed. */
const noSpace = (): (() => void) => {
  const { write, create } = Box.prototype;
  const fail = (): never => {
    throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
  };
  Box.prototype.write = fail;
  Box.prototype.create = fail;
  return (): void => void Object.assign(Box.prototype, { write, create });
};
const HOW = /\/onepeek-owl:projects/;

for (const before of [false, true]) {
  const when = before ? "from before the box is shown" : "from after the box is shown";
  for (const said of ["No", "rather not"]) {
    test(`${said} in the box on a full disk, ${when}: the person is told, and the Yes is gone`, async () => {
      const f = await full(noSpace, before);
      let out: HookOut;
      try {
        out = f.say(said);
      } finally {
        f.end();
      }
      assert.match(out.systemMessage ?? "", /could not save your No .*Yes was removed/);
      assert.match(out.systemMessage ?? "", HOW);
      assert.equal(choiceOf(boxOf(f.env.ctx), projectOf(f.dir)!.key), undefined);
      assert.ok(allChoices(boxOf(f.env.ctx)).some((c) => c.rev === f.other.rev), "another project's choice stays");
      await send(f.env.ctx);
      assert.equal(insights(f.env), 0);
    });

    test(`${said} in the box over a folder that cannot be written, ${when}: the person is told, and the Yes is void`, root, async () => {
      const f = await full(shut(0o500), before);
      let out: HookOut;
      try {
        out = f.say(said);
      } finally {
        f.end();
      }
      assert.match(out.systemMessage ?? "", /could not save your No .*Yes was removed/);
      assert.match(out.systemMessage ?? "", HOW);
      assert.equal(choiceOf(boxOf(f.env.ctx), projectOf(f.dir)!.key), undefined);
      assert.ok(allChoices(boxOf(f.env.ctx)).some((c) => c.rev === f.other.rev), "another project's choice stays");
      await send(f.env.ctx);
      assert.equal(insights(f.env), 0);
      setChoice(boxOf(f.env.ctx), projectOf(f.dir)!, false, f.env.clock.now); // as the choices page does, later
      assert.equal(choiceOf(boxOf(f.env.ctx), projectOf(f.dir)!.key)?.included, false);
    });
  }

  test(`a No that cannot even void the Yes, ${when}: the person is told that the Yes still counts and how to stop`, root, async () => {
    const f = await full((ask) => {
      const files = readdirSync(join(ask, "choices")).map((n) => join(ask, "choices", n));
      for (const n of files) chmodSync(n, 0o400);
      const open = shut(0o500)(ask);
      return (): void => {
        open();
        for (const n of files) chmodSync(n, 0o600);
      };
    }, before);
    let out: HookOut;
    try {
      out = f.say("No");
    } finally {
      f.end();
    }
    assert.match(out.systemMessage ?? "", /could not save your No .*paused everywhere/);
    assert.match(out.systemMessage ?? "", HOW);
    assert.match(out.systemMessage ?? "", /\/onepeek-owl:resume/);
    assert.equal(orders(f.env).length, 1, "what waits is still deleted");
    await send(f.env.ctx);
    assert.equal(insights(f.env), 0);
  });
}

test("a No whose box note is stuck or whose old tokens cannot be removed is saved, and silent", root, async () => {
  for (const dir of ["sessions", "choices-sent"]) {
    const f = await full((ask) => shut(0o500)(join(ask, dir)));
    try {
      assert.deepEqual(f.say("No"), {}, dir);
    } finally {
      f.end();
    }
    assert.equal(choiceOf(boxOf(f.env.ctx), projectOf(f.dir)!.key)?.included, false, dir);
    assert.equal(orders(f.env).length, 1, dir);
  }
});

test("a No over an unreadable choice is told, and a Yes or a No that is saved says nothing", root, async () => {
  const f = await full((ask) => {
    chmodSync(join(ask, "choices"), 0);
    return () => chmodSync(join(ask, "choices"), 0o700);
  });
  try {
    assert.match(f.say("No").systemMessage ?? "", /Owl is paused everywhere/);
  } finally {
    f.end();
  }
  for (const said of ["Yes", "No"]) assert.deepEqual((await full(() => () => undefined)).say(said), {}, said);
});

test("a box whose answer was in Claude's own input, or of another call, voids no Yes", async () => {
  const a = await asked(true);
  const { paths } = a.env.ctx;
  const q = projectQuestion(projectOf(a.dir)!);
  for (const call of ["call-2", ""]) {
    const out = onAsk({ hook_event_name: "PostToolUse", session_id: "chat-1", cwd: a.dir, tool_name: "AskUserQuestion", tool_use_id: call, tool_input: { questions: [q] }, tool_response: { answers: { [q.question]: "No" } } }, paths, true, a.env.clock.now);
    assert.match(out?.systemMessage ?? "", /was not saved.*still counts/);
  }
  assert.equal(choiceOf(boxOf(a.env.ctx), projectOf(a.dir)!.key)?.included, true);
});

for (const mode of ["paused", "off"] as const) {
  test(`${mode} here when the order cannot be saved: this folder's mode is saved and Owl is paused everywhere`, async () => {
    const w = await world();
    const { paths } = w.env.ctx;
    writeFileSync(ordersAt(w.env), ""); // no order can be saved
    // the disk is full once the folder's mode is written: a lock of a live process refuses every later change
    const out = { line: (s: string): void => {
      w.env.lines.push(s);
      if (s.startsWith("This project is now")) writeFileSync(`${paths.stateFile}.lock`, `${process.pid}-full`);
    } };
    assert.equal(orderMode(paths, out, mode, w.dir), false);
    assert.match(w.env.lines.join(), /nothing is sent while Owl is paused everywhere.*then type \/onepeek-owl:resume/);
    assert.ok(folderOff(paths.stateFile, w.dir));
    assert.equal(readState(paths.stateFile).global, "paused", "for every later process");
    const said = w.env.lines.join("\n");
    assert.doesNotMatch(said, /could not be saved either/);
    assert.match(said, new RegExp(`This project is now ${mode}`));
  });
}

test("a mode that was saved, though open questions could not be dropped, is not called unsaved", root, async () => {
  for (const broken of [false, true]) {
    const w = await world();
    const { paths } = w.env.ctx;
    if (broken) writeFileSync(ordersAt(w.env), "");
    chmodSync(join(paths.root, "ask"), 0o500);
    try {
      assert.equal(orderMode(paths, say(w.env), "paused", undefined), false);
    } finally {
      chmodSync(join(paths.root, "ask"), 0o700);
    }
    assert.equal(readState(paths.stateFile).global, "paused");
    const said = w.env.lines.join("\n");
    assert.doesNotMatch(said, /did not change|could not be saved either/);
    assert.match(said, /Capture is paused, /);
    assert.equal(/is still deleted/.test(said), !broken);
  }
});

test("a pause on a full disk that frees up later: a later process sends nothing", async () => {
  for (const here of [false, true]) {
    const w = await world();
    const { paths } = w.env.ctx;
    writeFileSync(ordersAt(w.env), ""); // no order, and no lock for the modes: the disk is full
    writeFileSync(`${paths.stateFile}.lock`, `${process.pid}-full`);
    assert.equal(orderMode(paths, say(w.env), "paused", here ? w.dir : undefined), false);
    assert.match(w.env.lines.join(), /Owl is paused everywhere, so nothing is sent/);
    rmSync(ordersAt(w.env));
    rmSync(`${paths.stateFile}.lock`);
    await send(w.env.ctx);
    assert.deepEqual(sentKinds(w.env), []);
    assert.equal(orderMode(paths, say(w.env), "on", undefined), true);
    assert.equal(readState(paths.stateFile).global, "on");
    await send(w.env.ctx);
    assert.deepEqual(sentKinds(w.env), [], "what waited is deleted by the resume");
  }
});

/** Waits under the project's Yes: a ready draft, an item for the person, and one that is in the spool. Another project's stays. */
for (const by of ["box", "page"] as const) for (const then of ["No stands", "new Yes", "paused"] as const) {
  test(`a real kill between the No and its order (${by}), then ${then}: the next helper run leaves nothing of it`, async () => {
    const env = await makeEnv();
    const { paths } = env.ctx;
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-kill-")));
    const p = projectOf(dir)!;
    const q = projectQuestion(p);
    const who = boundTo(paths)!;
    const call = { session_id: "chat-1", cwd: dir, tool_name: "AskUserQuestion", tool_use_id: "call-1", tool_input: { questions: [q] } };
    for (const n of ["SessionStart", "PreToolUse"]) onAsk({ hook_event_name: n, ...call }, paths, true, env.clock.now);
    const c = setChoice(boxOf(env.ctx), p, true, env.clock.now);
    const other = setChoice(boxOf(env.ctx), { key: "other", name: "other", path: "/work/other", kind: "folder" }, true, env.clock.now);
    for (const x of [c, other]) markChoiceSent(boxOf(env.ctx), x);
    await saveReady(env.ctx, ready("old", env.clock.now, who, c.ref));
    const base = ready("w", env.clock.now, who, c.ref);
    const item = (id: string, x: Choice): object => ({ ...base, id: idOf(id), projectId: x.ref, yes: yesOf(x), topic: "highlight", text: "Built a layer for invented carts." });
    await env.ctx.drafts.change(who, (l) => void l.waiting.push(item("w1", c) as never, item("w2", other) as never));
    const at = (f: string): string => JSON.stringify(join(repoRoot(), "dist", f));
    const end = { hook_event_name: "PostToolUse", ...call, tool_response: { answers: { [q.question]: "No" } } };
    const home = mkdtempSync(join(tmpdir(), "owl-kill-home-"));
    const act = by === "box"
      ? `const { onAsk } = await import(${at("src/hook/ask.js")}); onAsk(${JSON.stringify(end)}, paths, true, ${env.clock.now});`
      : `const { ChoicesPage } = await import(${at("src/project/page.js")}); const pg = new ChoicesPage(paths, [${JSON.stringify(p)}]);
         const r = (method, body) => pg.handle({ method, path: "/" + pg.secret, host: "h", body }, "h"); r("GET"); r("POST", "view=0");`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", `
      import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module";
      const real = fs.renameSync;
      fs.renameSync = (a, b) => { real(a, b); if (/ask.choices.[^/]+$/.test(String(b))) { process.kill(process.pid, "SIGKILL"); for (;;); } };
      syncBuiltinESMExports();
      const paths = ${JSON.stringify(paths)};
      ${act}
    `], { env: { PATH: SYS_PATH, HOME: home, CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_ENTRYPOINT: "cli" }, stdio: "ignore" });
    assert.equal(await new Promise((r) => child.once("exit", (_c, sig) => r(sig))), "SIGKILL");
    assert.equal(choiceOf(boxOf(env.ctx), p.key)?.included, false);
    assert.deepEqual(orders(env), []);
    if (then === "new Yes") setChoice(boxOf(env.ctx), p, true, env.clock.now);
    if (then === "paused") writeState(paths.stateFile, { global: "paused", projects: {}, notice_shown: true });
    await send(env.ctx);
    const left = await env.ctx.drafts.change(who, (l) => [...l.ready, ...l.waiting].map((d) => d.id));
    assert.deepEqual(left, [idOf("w2")], "only the other project's");
    assert.equal(env.ctx.spool.items().filter((i) => i.draft?.content?.kind === "insights" && i.state !== "sent").length, 0);
    assert.equal(insights(env), 0);
  });
}

test("the sweep decides from one read: any single read that fails holds the drafts", async () => {
  const w = await world();
  const { ctx } = w.env;
  const who = boundTo(ctx.paths)!;
  const item = { ...ready("w", w.env.clock.now, who, w.here.ref), yes: yesOf(w.here), topic: "highlight", text: "x" };
  await ctx.drafts.change(who, (l) => void l.waiting.push(item as never));
  const dir = join(ctx.paths.root, "ask", "choices");
  const real = { readdirSync: fs.readdirSync, readFileSync: fs.readFileSync };
  for (let bad = 0; bad < 6; bad++) {
    let n = 0;
    for (const f of ["readdirSync", "readFileSync"] as const) {
      (fs as unknown as Record<string, unknown>)[f] = (p: unknown, ...more: unknown[]) => {
        if (String(p).startsWith(dir) && n++ === bad) throw Object.assign(new Error("EIO"), { code: "EIO" });
        return (real[f] as (...a: unknown[]) => unknown)(p, ...more);
      };
    }
    syncBuiltinESMExports();
    try {
      await sweepDrafts(ctx);
    } finally {
      Object.assign(fs, real);
      syncBuiltinESMExports();
    }
    assert.ok(n > 0, "the choices were read");
    assert.equal(await ctx.drafts.change(who, (l) => l.waiting.length), 1, `read ${bad} failed`);
  }
});

test("an unreadable choice holds the drafts, and another owner's stay", root, async () => {
  const w = await world();
  const dir = join(w.env.ctx.paths.root, "ask", "choices");
  const other = { ...boundTo(w.env.ctx.paths)!, installId: "install-2", accountId: "account-2" };
  const theirs = (): Promise<number | null> => w.env.ctx.drafts.change(other, (l) => l.waiting.length);
  await w.env.ctx.drafts.change(other, (l) => void l.waiting.push({ ...ready("o", w.env.clock.now, other, "ref-2"), yes: "y", topic: "highlight", text: "x" } as never));
  chmodSync(dir, 0);
  try {
    const who = boundTo(w.env.ctx.paths)!;
    const item = { ...ready("w", w.env.clock.now, who, w.here.ref), yes: yesOf(w.here), topic: "highlight", text: "x" };
    await w.env.ctx.drafts.change(who, (l) => void l.waiting.push(item as never));
    await send(w.env.ctx);
    assert.equal((await w.env.ctx.drafts.change(who, (l) => l.waiting.length)), 1);
    assert.equal(await theirs(), 1);
  } finally {
    chmodSync(dir, 0o700);
  }
});
