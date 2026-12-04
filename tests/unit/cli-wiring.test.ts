// The commands and the helper delete what waits (LLD §7, UC-PLG-005): disconnect, a new connect, pause, off, project off; and
// a disconnect before any connect, the damaged mark, what a release holds and what status says.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { disconnect } from "../../src/cli/cli.js";
import { changeMode, connect, status, uninstall, verify } from "../../src/cli/commands.js";
import { openCtx } from "../../src/cli/ctx.js";
import { send } from "../../src/cli/engine.js";
import { onAsk } from "../../src/hook/ask.js";
import { pathsFor } from "../../src/paths.js";
import { folderKey } from "../../src/project/key.js";
import { choiceOf, setChoice } from "../../src/project/choices.js";
import { binding, boundTo, epoch, orderFiles, readOrder, readState, tokenDir, type Binding } from "../../src/state/store.js";
import { addDrafts, boxOf, idOf, ready, saveReady, SHOP } from "../helpers/draft.js";
import { connectViaLoopback, fakeBrowser, freePort, makeEnv, NO_OS_STORE, type Env } from "../helpers/env.js";
import { repoRoot } from "../helpers/paths.js";

const owner = (env: Env): Binding => boundTo(env.ctx.paths)!;
const refOf = (env: Env, key = SHOP.key): string => choiceOf(boxOf(env.ctx), key)!.ref;
const say = (env: Env): { line: (s: string) => void } => ({ line: (s) => void env.lines.push(s) });
const draftsLeft = async (env: Env, who: Binding): Promise<string[]> => (await env.ctx.drafts.list(who)).map((d) => d.id);
const inSpool = (env: Env): string[] => env.ctx.spool.items().filter((i) => i.state === "pending").map((i) => i.id);
/** Makes the waiting list busy: its lock is held by this live process. */
function holdDrafts(env: Env): void {
  mkdirSync(join(env.ctx.paths.root, "insight"), { recursive: true });
  (env.ctx.drafts as unknown as { deleteAll: () => Promise<void> }).deleteAll = async () => {
    throw new Error("drafts are busy");
  };
}

async function waiting(): Promise<Env> {
  const env = await makeEnv();
  await saveReady(env.ctx, ready("a", env.clock.now, owner(env), refOf(env)));
  await env.add("b");
  mkdirSync(tokenDir(env.ctx.paths.root), { recursive: true });
  return env;
}

for (const mode of ["paused", "off"] as const) {
  test(`${mode}: what waits and every open question go`, async () => {
    const env = await waiting();
    const before = epoch(env.ctx.paths.root);
    await changeMode(env.ctx, say(env), mode, undefined);
    assert.equal(readState(env.ctx.paths.stateFile).global, mode);
    assert.deepEqual(await draftsLeft(env, owner(env)), []);
    assert.deepEqual(inSpool(env), []);
    assert.equal(existsSync(tokenDir(env.ctx.paths.root)), false);
    assert.notEqual(epoch(env.ctx.paths.root), before);
  });

  test(`${mode}: a list that is busy is told, and nothing is sent before it is deleted`, async () => {
    const env = await waiting();
    holdDrafts(env);
    await changeMode(env.ctx, say(env), mode, undefined);
    assert.match(env.lines.join("\n"), /could not be deleted/);
    await changeMode(env.ctx, say(env), "on", undefined);
    const calls = env.server.seen.length;
    assert.equal(await send(env.ctx), "wait");
    assert.equal(env.server.seen.length, calls);
    assert.ok(orderFiles(env.ctx.paths).length > 0);
    const said: string[] = [];
    status(env.ctx, { line: (s) => void said.push(s) });
    assert.match(said.join("\n"), /still has to be deleted/);
  });
}

test("a pause keeps an unreported project choice: a No is always told", async () => {
  const env = await makeEnv();
  setChoice(boxOf(env.ctx), SHOP, false, env.clock.now);
  env.server.failNext = { status: 0, network: true };
  await send(env.ctx);
  await changeMode(env.ctx, say(env), "paused", undefined);
  await changeMode(env.ctx, say(env), "on", undefined);
  env.clock.now += 3_600_000;
  await send(env.ctx);
  assert.ok(env.ctx.spool.items().some((i) => i.state === "sent" && i.signed?.record.kind === "project_choice"));
});

test("off here: the project's waiting work goes, another project's stays", async () => {
  const env = await makeEnv();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-here-")));
  mkdirSync(join(dir, "sub"));
  const here = setChoice(boxOf(env.ctx), { key: folderKey(dir), name: "here", path: dir, kind: "folder" }, true, env.clock.now);
  await saveReady(env.ctx, ready("a", env.clock.now, owner(env), refOf(env)), ready("h", env.clock.now, owner(env), here.ref));
  await changeMode(env.ctx, say(env), "off", dir);
  assert.deepEqual(await draftsLeft(env, owner(env)), [idOf("a")]);
});

test("disconnect: the old owner's list is deleted first; a busy one is told and the next disconnect finishes it", async () => {
  const env = await waiting();
  const { paths } = env.ctx;
  mkdirSync(join(paths.root, "insight"), { recursive: true });
  // a live process holds the list
  writeFileSync(join(paths.root, "insight", "lock"), `${process.pid}-abcdef`);
  const said: string[] = [];
  assert.equal(await uninstall(env.ctx, { line: (s) => void said.push(s) }), false);
  assert.match(said.join("\n"), /could not be deleted/);
  assert.ok(existsSync(paths.removingFile));
  rmSync(join(paths.root, "insight", "lock"));
  const open = { tool: "claude_code" as const, paths, ...NO_OS_STORE };
  assert.equal(await disconnect("claude_code", { line: () => undefined }, { open: () => openCtx({ paths, ...NO_OS_STORE }), at: () => open, unhook: () => undefined }), 0);
  assert.deepEqual(readdirSync(paths.root), ["disconnected"]);
});

test("another account connects: the first one's work, choices and questions go", async () => {
  const env = await waiting();
  const old = owner(env);
  env.server.accountEmail = "other@example.test";
  env.server.accountRef = "acct-2";
  const port = await freePort();
  assert.ok((await connect(env.ctx, say(env), { reset: true, port, timeoutMs: 8000, openUrl: fakeBrowser(port, (st) => `code=CODE&state=${st}`).open })).ok);
  assert.deepEqual(await draftsLeft(env, old), []);
  assert.equal(existsSync(join(env.ctx.paths.root, "ask", "choices")), false);
});

test("account switch: the job ledger and the daily and past items waiting for review go; the same account keeps them", async () => {
  const seed = (root: string): void => {
    for (const d of ["jobs", "review-waiting"]) {
      mkdirSync(join(root, d), { recursive: true });
      writeFileSync(join(root, d, `${"a".repeat(64)}.json`), JSON.stringify({ kind: "daily", state: "due" }));
    }
  };
  const left = (root: string): boolean[] => ["jobs", "review-waiting"].map((d) => existsSync(join(root, d)));
  const env = await waiting();
  const { root } = env.ctx.paths;
  seed(root);
  const port = await freePort();
  // without --reset the second connect refuses ("already connected"): that is why a plain second connect returns false
  assert.equal((await connect(env.ctx, say(env), { port, timeoutMs: 8000, openUrl: fakeBrowser(port, (st) => `code=CODE&state=${st}`).open })).ok, false);
  assert.deepEqual(left(root), [true, true]);
  const same = await freePort();
  assert.ok((await connect(env.ctx, say(env), { reset: true, port: same, timeoutMs: 8000, openUrl: fakeBrowser(same, (st) => `code=CODE&state=${st}`).open })).ok);
  assert.deepEqual(left(root), [true, true], "the same account keeps its jobs");
  env.server.accountEmail = "other@example.test";
  env.server.accountRef = "acct-2";
  const other = await freePort();
  assert.ok((await connect(env.ctx, say(env), { reset: true, port: other, timeoutMs: 8000, openUrl: fakeBrowser(other, (st) => `code=CODE&state=${st}`).open })).ok);
  assert.deepEqual(left(root), [false, false]);
});

test("the same account connects again: no old draft, no question under the old install, the choices stay", async () => {
  const env = await waiting();
  env.server.registerVersion = undefined; // an older server
  const old = owner(env);
  const port = await freePort();
  assert.ok((await connect(env.ctx, say(env), { reset: true, port, timeoutMs: 8000, openUrl: fakeBrowser(port, (st) => `code=CODE&state=${st}`).open })).ok);
  assert.deepEqual(await draftsLeft(env, old), []);
  assert.equal(binding(env.ctx.paths), undefined);
  assert.ok(readdirSync(join(env.ctx.paths.root, "ask", "choices")).length > 0);
});

test("a connect whose old list is busy says so and deletes it before anything is sent", async () => {
  const env = await waiting();
  holdDrafts(env);
  const old = owner(env);
  const port = await freePort();
  assert.ok((await connect(env.ctx, say(env), { reset: true, port, timeoutMs: 8000, openUrl: fakeBrowser(port, (st) => `code=CODE&state=${st}`).open })).ok);
  assert.match(env.lines.join("\n"), /could not be deleted/);
  assert.equal(readOrder(orderFiles(env.ctx.paths)[0]!)?.installId, old.installId);
});

for (const [why, code] of [["install_paused", 403], ["key_revoked", 403]] as const) {
  test(`the server says ${why}: every open question is void`, async () => {
    const env = await waiting();
    const before = epoch(env.ctx.paths.root);
    env.server.failNext = { status: code, reason: why };
    await send(env.ctx);
    assert.notEqual(epoch(env.ctx.paths.root), before);
    assert.equal(existsSync(tokenDir(env.ctx.paths.root)), false);
  });
}

test("test_uninstall_never_connected_no_key: a first disconnect makes no key", async () => {
  const root = join(mkdtempSync(join(tmpdir(), "owl-never-")), "worklog");
  const keys: string[][] = [];
  const at = { tool: "claude_code" as const, paths: pathsFor(root), platform: "darwin" as const, exec: async (_c: string, args: string[], stdin?: string) => {
    keys.push([...args, stdin ?? ""]);
    return { ok: false, out: "", code: 44 };
  } };
  const said: string[] = [];
  assert.equal(await disconnect(undefined, { line: (s) => void said.push(s) }, { open: () => openCtx(at), at: (t) => ({ ...at, tool: t, paths: pathsFor(t === "claude_code" ? root : join(root, "tools", t)) }), unhook: () => undefined }), 0);
  assert.deepEqual(keys.filter((k) => k[0] === "-i" || k[0] === "add-generic-password"), []);
  assert.deepEqual(readdirSync(root), ["disconnected"]);
  assert.match(said.join("\n"), /Disconnected/);
});

test("test_reset_clears_damaged_mark: verify is clean after connect --reset", async () => {
  const env = await makeEnv();
  await addDrafts(env.ctx, ["a", "b"]);
  const lines = readFileSync(env.ctx.paths.spoolFile, "utf8").split("\n");
  lines[0] = "AAAA";
  writeFileSync(env.ctx.paths.spoolFile, lines.join("\n"));
  assert.equal(verify(env.ctx, say(env)), false);
  assert.ok(await connectViaLoopback(env, true, true));
  assert.equal(verify(env.ctx, say(env)), true);
});

test("a release holds the question and the save tool's declaration", () => {
  const { files } = JSON.parse(readFileSync(join(repoRoot(), "package.json"), "utf8")) as { files: string[] };
  assert.ok(files.includes("prompt/") && files.includes(".mcp.json"));
  const assemble = readFileSync(join(repoRoot(), "scripts", "assemble.mjs"), "utf8");
  assert.match(assemble, /\["prompt"\]/);
  assert.match(assemble, /\["\.mcp\.json"\]/);
});

for (const blocked of ["revoked", "expired", "reconnect"] as const) {
  test(`status, ${blocked}: the command it names works`, async () => {
    const env = await makeEnv();
    env.ctx.saveControls({ blocked });
    const said: string[] = [];
    status(env.ctx, { line: (s) => void said.push(s) });
    assert.match(said.join("\n"), /type \/onepeek-owl:reset\./); // the reset skill runs `connect --reset`; plain connect answers "already connected"
  });
}

async function reconnect(env: Env, reset: boolean): Promise<{ ok: boolean; why?: string }> {
  const port = await freePort();
  return connect(env.ctx, say(env), { reset, port, timeoutMs: 8000, openUrl: fakeBrowser(port, (st) => `code=CODE&state=${st}`).open });
}

test("connect binds the install to the account of the install answer", async () => {
  const env = await makeEnv({ connected: false });
  env.server.accountRef = "acct-x";
  assert.ok((await reconnect(env, false)).ok);
  const b = boundTo(env.ctx.paths);
  assert.equal(b?.accountId, "acct-x");
  assert.equal(b?.installId, env.ctx.vault().install!.install_id);
  assert.equal(b?.consent, true);
});

for (const ref of [undefined, "", "a b", "x".repeat(200)]) {
  test(`an install answer with no usable account (${String(ref).slice(0, 5)}): nothing is connected, the sign-in is revoked`, async () => {
    const env = await makeEnv({ connected: false });
    env.server.accountRef = ref;
    const r = await reconnect(env, false);
    assert.equal(r.ok, false);
    assert.match(r.why ?? "", /did not say which account/);
    assert.equal(existsSync(env.ctx.paths.vaultFile), false);
    assert.equal(boundTo(env.ctx.paths), undefined);
    assert.ok(env.server.seen.some((s) => s.path === "/api/v1/oauth/revoke"));
  });
}

test("the same email but another account: the first one's choices go", async () => {
  const env = await waiting();
  env.server.accountRef = "acct-2";
  assert.ok((await reconnect(env, true)).ok);
  assert.equal(existsSync(join(env.ctx.paths.root, "ask", "choices")), false);
  assert.equal(boundTo(env.ctx.paths)?.accountId, "acct-2");
});

test("insights_consent_version of the register answer: with it Owl may ask and send at once; missing or null, nothing", async () => {
  for (const version of ["insights-7", null, undefined]) {
    const env = await makeEnv({ connected: false });
    env.server.consent = true;
    env.server.consentVersion = "insights-7";
    env.server.registerVersion = version;
    const port = await freePort();
    assert.ok((await connect(env.ctx, say(env), { port, timeoutMs: 8000, openUrl: fakeBrowser(port, (st) => `code=CODE&state=${st}`).open })).ok);
    const p = { key: "key-p", name: "p", path: "/work/p", kind: "git" as const };
    const start = onAsk({ hook_event_name: "SessionStart", session_id: "c1", cwd: repoRoot() }, env.ctx.paths, true, env.clock.now);
    if (version) {
      assert.equal(binding(env.ctx.paths)?.consentVersion, "insights-7");
      assert.ok(start?.hookSpecificOutput?.additionalContext);
      const c = setChoice(boxOf(env.ctx), p, true, env.clock.now);
      await saveReady(env.ctx, ready("a", env.clock.now, owner(env), c.ref));
      await send(env.ctx);
      assert.ok(env.server.accepted.length > 0);
      assert.ok(env.server.accepted.every((r) => (r.record as { consent_version?: string }).consent_version === "insights-7"));
      continue;
    }
    assert.equal(binding(env.ctx.paths), undefined);
    assert.equal(start, undefined);
    await env.ctx.drafts.change(owner(env), (l) => void l.ready.push(ready("a", env.clock.now, owner(env), "p")));
    await send(env.ctx);
    assert.deepEqual(env.server.accepted, []);
    assert.equal(env.server.seen.some((s) => s.path.endsWith("/records")), false);
  }
});
