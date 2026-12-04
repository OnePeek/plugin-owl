// UC-PLG-005: what a disconnect does when the OS key store is away, refuses the delete, or when the command is cut off half
// way. A fake keychain and a fake server only.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { disconnect } from "../../src/cli/cli.js";
import { connect, finishCleanup, NOT_REVOKED, OFFLINE, resumeDisconnect, setMode, uninstall, UNFINISHED, type Leftover } from "../../src/cli/commands.js";
import { openCtx, type Ctx } from "../../src/cli/ctx.js";
import { withLock } from "../../src/cli/lock.js";
import { unwire } from "../../src/cli/setup.js";
import type { ToolId } from "../../src/adapters/types.js";
import { handle } from "../../src/hook/enqueue.js";
import { install } from "../../src/install/index.js";
import { hookCommand } from "../../src/install/main.js";
import type { Exec } from "../../src/keystore/os.js";
import { pathsFor, type Paths } from "../../src/paths.js";
import { fakeBrowser, freePort, makeEnv, WEB } from "../helpers/env.js";
import { FakeServer } from "../helpers/fake.js";
import { repoRoot } from "../helpers/paths.js";

type Delete = (drop: () => void) => ReturnType<Exec>;
interface Keychain {
  keys: Map<string, string>;
  /** Accounts whose reads fail. */
  locked: Set<string>;
  /** How a delete of this account behaves; by default it works. */
  deletes: Map<string, Delete>;
  exec: Exec;
}

function keychain(): Keychain {
  const k: Keychain = {
    keys: new Map(),
    locked: new Set(),
    deletes: new Map(),
    exec: async (_cmd, args, stdin) => {
      const account = args[4] as string;
      if (args[0] === "-i") {
        const m = /-a (\S+) -w ([0-9a-f]{64})/.exec(stdin ?? "")!;
        k.keys.set(m[1]!, m[2]!);
        return { ok: true, out: "" };
      }
      if (args[0] === "find-generic-password") {
        if (k.locked.has(account)) return { ok: false, out: "", code: 51 };
        const v = k.keys.get(account);
        return v ? { ok: true, out: v } : { ok: false, out: "", code: 44 };
      }
      const drop = (): void => void k.keys.delete(account);
      const d = k.deletes.get(account);
      if (d) return d(drop);
      drop();
      return { ok: true, out: "" };
    },
  };
  return k;
}

const ACCT: Record<string, string> = { claude_code: "master-key", codex: "master-key-codex" };
const CLAUDE: ToolId = "claude_code";

interface Device {
  home: string;
  k: Keychain;
  server: FakeServer;
  lines: string[];
  at: (t: ToolId) => Leftover & { paths: Paths };
  open: (t: ToolId) => Promise<Ctx>;
  connect: (t: ToolId) => Promise<boolean>;
  disconnect: (only?: ToolId) => Promise<number>;
  revokes: () => number;
}

/** A computer with these tools connected, and a Codex hook entry when Codex is one of them. */
async function device(...tools: ToolId[]): Promise<Device> {
  const home = mkdtempSync(join(tmpdir(), "owl-disc-"));
  const k = keychain();
  const server = new FakeServer();
  const lines: string[] = [];
  const env = { HOME: home };
  const listFile = join(home, ".onepeek", "worklog", "installed-hooks.json");
  const root = join(home, ".onepeek", "worklog");
  const at = (tool: ToolId): Leftover => ({ tool, paths: pathsFor(tool === CLAUDE ? root : join(root, "tools", tool)), platform: "darwin", exec: k.exec });
  const open = (tool: ToolId): Promise<Ctx> => openCtx({ ...at(tool), fetchImpl: server.fetch, info: { env: "prod", apiBase: server.base, webBase: WEB, pluginVersion: "0.2.0" } });
  const d: Device = {
    home, k, server, lines, at, open,
    connect: async (tool) => {
      await finishCleanup(at(tool), { line: (s) => void lines.push(s) }); // as the command does
      const port = await freePort();
      const ctx = await open(tool);
      return (await connect(ctx, { line: () => undefined }, { port, timeoutMs: 8000, openUrl: fakeBrowser(port, (st) => `code=CODE&state=${st}`).open })).ok;
    },
    disconnect: (only) => disconnect(only, { line: (s) => void lines.push(s) }, { open, at, unhook: (o) => unwire({ env, listFile, owlBase: join(home, ".onepeek", "owl"), ...(o ? { only: o } : {}), out: () => undefined }) }),
    // the first try may be answered with a fresh nonce, so the same body can be sent twice
    revokes: () => new Set(server.seen.filter((s) => s.path === "/api/v1/oauth/revoke").map((s) => s.body)).size,
  };
  if (tools.includes("codex")) {
    mkdirSync(join(home, ".codex"));
    install({ env, listFile, command: (t) => hookCommand("/usr/local/bin/node", "/opt/owl/dist/src/hook/enqueue.js", t)!, out: () => undefined });
  }
  for (const t of tools) assert.equal(await d.connect(t), true);
  for (const t of tools) {
    mkdirSync(at(t).paths.queueDir, { recursive: true });
    writeFileSync(join(at(t).paths.queueDir, "s1.jsonl"), "{}\n");
  }
  return d;
}

/** Every file under `dir` with its bytes. */
function files(dir: string): Record<string, string> {
  return Object.fromEntries(readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? Object.entries(files(f)) : [[f, readFileSync(f).toString("hex")]];
  }));
}

const same = async (d: Device, run: () => Promise<number>): Promise<void> => {
  const before = files(d.home);
  const keys = [...d.k.keys];
  assert.equal(await run(), 1);
  assert.deepEqual(files(d.home), before);
  assert.deepEqual([...d.k.keys], keys);
  assert.equal(d.revokes(), 0);
  assert.match(d.lines.join("\n"), /key store is unavailable.*Nothing was changed/);
};

const ev = (name: string): string => JSON.stringify({ hook_event_name: name, session_id: "s1", cwd: "/w", transcript_path: "/x.jsonl" });
const refuse: Delete = async () => ({ ok: false, out: "", code: 1 });
const timeout = (d: Device, works: boolean, thenLocked = false): Delete => async (drop) => {
  if (works) drop();
  if (thenLocked) d.k.locked.add("master-key");
  return { ok: false, out: "", code: 1, timedOut: true };
};
const crash: Delete = async (drop) => {
  drop();
  throw new Error("killed");
};
const clean = (d: Device): void => assert.deepEqual(Object.keys(files(d.at(CLAUDE).paths.root)), [d.at(CLAUDE).paths.disconnectedFile]);
const cutOff = async (d: Device): Promise<void> => {
  d.k.deletes.set("master-key", crash);
  await assert.rejects(d.disconnect(), /killed/);
  d.k.deletes.clear();
  assert.ok(existsSync(d.at(CLAUDE).paths.removingFile) && existsSync(d.at(CLAUDE).paths.vaultFile));
};

test("key store unavailable at open, one tool: nothing changes and nothing is revoked", async () => {
  const d = await device(CLAUDE);
  d.k.locked.add("master-key");
  await same(d, () => d.disconnect());
  await same(d, () => d.disconnect(CLAUDE));
});

for (const t of [CLAUDE, "codex"] as const) {
  test(`key store unavailable at open for ${t}, one of two tools: neither changes, hooks included`, async () => {
    const d = await device(CLAUDE, "codex");
    d.k.locked.add(ACCT[t]!);
    await same(d, () => d.disconnect());
  });
}

test("a tool that was never set up gets no key when another tool cannot be opened", async () => {
  const d = await device("codex");
  d.k.locked.add("master-key-codex");
  await same(d, () => d.disconnect());
});

test("key store unavailable between open and delete: nothing changes", async () => {
  const d = await device(CLAUDE);
  const ctx = await d.open(CLAUDE);
  d.k.locked.add("master-key");
  await same(d, async () => ((await uninstall(ctx, { line: (s) => void d.lines.push(s) })) ? 0 : 1));
});

test("the delete fails: nothing changes, and the next disconnect works", async () => {
  const d = await device(CLAUDE);
  d.k.deletes.set("master-key", refuse);
  await same(d, () => d.disconnect());
  d.k.deletes.clear();
  assert.equal(await d.disconnect(), 0);
  assert.equal(d.revokes(), 1);
  clean(d);
});

test("the delete fails for the second of two tools: the first stays disconnected, the second is unchanged, both are named", async () => {
  const d = await device(CLAUDE, "codex");
  d.k.deletes.set("master-key-codex", refuse);
  const codexRoot = d.at("codex").paths.root;
  const before = [files(codexRoot), files(join(d.home, ".codex"))];
  assert.equal(await d.disconnect(), 1);
  assert.deepEqual([files(codexRoot), files(join(d.home, ".codex"))], before);
  assert.equal(d.revokes(), 1);
  assert.equal(existsSync(d.at(CLAUDE).paths.vaultFile), false);
  assert.equal(d.lines.at(-1), "Disconnected: Claude Code. Not disconnected: Codex.");
  d.k.deletes.clear();
  assert.equal(await d.disconnect(), 0);
  assert.equal(existsSync(join(d.home, ".codex", "hooks.json")), false);
});

for (const only of [undefined, CLAUDE]) {
  test(`cut off after the key delete: the next disconnect (${only ?? "all"}) cleans up, and connect works`, async () => {
    const d = await device(CLAUDE);
    await cutOff(d);
    assert.equal(await d.disconnect(only), 0);
    assert.equal(d.lines.filter((l) => l.endsWith(NOT_REVOKED)).length, 1);
    clean(d);
    assert.equal(await d.connect(CLAUDE), true);
    assert.equal(existsSync(d.at(CLAUDE).paths.disconnectedFile), false);
  });
}

test("cut off after the key delete: the next connect cleans up and connects", async () => {
  const d = await device(CLAUDE);
  await cutOff(d);
  assert.equal(await d.connect(CLAUDE), true);
  assert.equal(existsSync(d.at(CLAUDE).paths.removingFile), false);
  assert.equal(existsSync(join(d.at(CLAUDE).paths.queueDir, "s1.jsonl")), false);
  assert.deepEqual(d.lines, [NOT_REVOKED]);
});

test("cut off with one tool, another tool's key store unavailable: nothing changes", async () => {
  const d = await device(CLAUDE, "codex");
  await cutOff(d);
  d.k.locked.add("master-key-codex");
  await same(d, () => d.disconnect());
});

test("the delete times out but the key is missing: it counts as deleted", async () => {
  const d = await device(CLAUDE);
  d.k.deletes.set("master-key", timeout(d, true));
  assert.equal(await d.disconnect(), 0);
  clean(d);
});

test("the delete times out and the key is still there: nothing changes", async () => {
  const d = await device(CLAUDE);
  d.k.deletes.set("master-key", timeout(d, false));
  await same(d, () => d.disconnect());
});

for (const worked of [true, false]) {
  for (const next of ["disconnect", "connect"] as const) {
    test(`the delete times out and the read fails (key ${worked ? "gone" : "still there"}), then ${next}`, async () => {
      const d = await device(CLAUDE);
      const p = d.at(CLAUDE).paths;
      const vault = readFileSync(p.vaultFile, "utf8");
      d.k.deletes.set("master-key", timeout(d, worked, true));
      const before = files(d.home);
      assert.equal(await d.disconnect(), 1);
      assert.deepEqual(files(d.home), { ...before, [p.removingFile]: "" }); // only the marker is new
      assert.equal(d.revokes(), 0);
      assert.match(d.lines.join("\n"), /not known whether the key was deleted/);
      // still locked: nothing more changes
      assert.equal(await d.disconnect(), 1);
      assert.deepEqual(files(d.home), { ...before, [p.removingFile]: "" });
      d.k.locked.clear();
      d.k.deletes.clear();
      if (next === "disconnect") {
        assert.equal(await d.disconnect(), 0);
        assert.equal(d.revokes(), worked ? 0 : 1); // starts over while the key is there
        clean(d);
        return;
      }
      assert.equal(await d.connect(CLAUDE), worked); // key still there: it is still connected
      assert.equal(existsSync(p.removingFile), false);
      assert.equal(readFileSync(p.vaultFile, "utf8") === vault, !worked);
      assert.ok((await d.open(CLAUDE)).vault().install);
    });
  }
}

test("while the removing marker exists hooks record nothing and no browser opens by itself", async () => {
  const d = await device(CLAUDE);
  const p = d.at(CLAUDE).paths;
  writeFileSync(p.removingFile, "");
  rmSync(p.vaultFile);
  rmSync(p.askedFile); // so that only the marker stops the page
  const before = files(d.home);
  for (const e of ["SessionStart", "UserPromptSubmit", "Stop"]) assert.equal(handle(ev(e), p, "/nowhere/drain.js", undefined, true), undefined);
  assert.equal(existsSync(p.askedFile), false, "connect was not started");
  assert.deepEqual(files(d.home), before);
});

test("status says a disconnect did not finish, and touches no key store", () => {
  const home = mkdtempSync(join(tmpdir(), "owl-status-"));
  const root = join(home, ".onepeek", "worklog");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "removing"), "");
  const r = spawnSync(process.execPath, [join(repoRoot(), "dist", "src", "cli", "cli.js"), "status"], { env: { HOME: home, USERPROFILE: home, PATH: "/nonexistent" }, encoding: "utf8", timeout: 10_000 });
  assert.equal(r.stdout, UNFINISHED + "\n");
  assert.deepEqual(readdirSync(root), ["removing"]);
});

test("a helper that starts as a disconnect ends makes no new key", async () => {
  // The helper sees the vault and waits for the lock that the disconnect holds; the vault is gone when it gets it. The lock
  // file names this test's own process, which is alive, so the helper has to wait.
  const home = mkdtempSync(join(tmpdir(), "owl-drain-"));
  const p = pathsFor(join(home, ".onepeek", "worklog"));
  mkdirSync(p.root, { recursive: true });
  writeFileSync(p.vaultFile, "{}");
  writeFileSync(p.lockFile, `${process.pid}-0`);
  const c = spawn(process.execPath, [join(repoRoot(), "dist", "src", "cli", "drain.js")], { env: { HOME: home, USERPROFILE: home, PATH: "/nonexistent" }, stdio: "ignore" });
  const ended = new Promise<void>((r) => c.on("close", () => r()));
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(c.exitCode, null, "it waits for the lock");
  rmSync(p.vaultFile);
  writeFileSync(p.disconnectedFile, "1");
  rmSync(p.lockFile);
  await ended;
  assert.deepEqual(readdirSync(p.root), ["disconnected"]);
});

test("the record of the key store is still there while the key is deleted, and gone after", async () => {
  const d = await device(CLAUDE);
  const p = d.at(CLAUDE).paths;
  let during = false;
  let late: unknown;
  d.k.deletes.set("master-key", async (drop) => {
    drop();
    during = existsSync(p.keyStoreFile);
    late = await d.open(CLAUDE).catch((e: unknown) => e); // a command that starts in between
    return { ok: true, out: "" };
  });
  assert.equal(await d.disconnect(), 0);
  assert.ok(during && late instanceof Error, "it makes no key and records no store");
  clean(d);
  assert.equal(d.k.keys.size, 0);
});

/** Wraps `paths` so `disconnected` appears the moment `prop` is first used: a disconnect between a check and a write. */
function disconnectsAt(paths: Paths, prop: keyof Paths): Paths {
  return new Proxy(paths, { get: (t, k) => {
    if (k === prop) writeFileSync(t.disconnectedFile, "1");
    return t[k as keyof Paths];
  } });
}

test("a hook, or a pause, that overlaps a disconnect leaves nothing behind", async () => {
  for (const [e, prop] of [["SessionStart", "vaultFile"], ["UserPromptSubmit", "vaultFile"]] as const) {
    const p = pathsFor(join(mkdtempSync(join(tmpdir(), "owl-late-")), "worklog"));
    mkdirSync(p.root, { recursive: true });
    assert.equal(handle(ev(e), disconnectsAt(p, prop), "/nowhere/drain.js", undefined, true), undefined, e);
    assert.deepEqual(readdirSync(p.root), ["disconnected"], e);
  }
  const env = await makeEnv();
  const { paths } = env.ctx;
  let reads = 0;
  env.ctx.paths = new Proxy(paths, { get: (t, k) => {
    if (k === "stateFile" && ++reads === 1) writeFileSync(t.disconnectedFile, "1"); // after it looked whether one had run, before its write
    return t[k as keyof Paths];
  } });
  setMode(env.ctx, { line: () => undefined }, "paused", undefined);
  assert.equal(existsSync(paths.stateFile), false);
});

/** Runs `meanwhile` (the rest of the other disconnect) while this one waits for its lock. */
async function overlap(d: Device, meanwhile: () => Promise<void> | void): Promise<number> {
  const { paths } = d.at(CLAUDE);
  let mine: Promise<number> | undefined;
  await withLock(paths.lockFile, async () => {
    d.lines.length = 0;
    mine = d.disconnect();
    await new Promise((r) => setTimeout(r, 300)); // it has seen the unfinished disconnect and waits for the lock
    await meanwhile();
  });
  return mine!;
}

test("two disconnects overlap and the other one finishes first: this one says so and succeeds", async () => {
  const d = await device(CLAUDE);
  let release = (): void => undefined;
  let reached = (): void => undefined;
  const atDelete = new Promise<void>((r) => (reached = r));
  d.k.deletes.set("master-key", async (drop) => {
    drop();
    reached();
    await new Promise<void>((r) => (release = r));
    return { ok: true, out: "" };
  });
  const first = d.disconnect();
  await atDelete;
  const second = d.disconnect();
  await new Promise((r) => setTimeout(r, 300)); // the second has seen the marker and waits for the lock
  release();
  assert.deepEqual([await first, await second], [0, 0]);
  assert.equal(d.lines.filter((l) => /Disconnected: this device's sign-in was revoked/.test(l)).length, 2);
  assert.equal(d.lines.filter((l) => /Another disconnect/.test(l)).length, 1);
  assert.equal(d.revokes(), 1);
  clean(d);
});

test("two disconnects overlap and a connect comes in between: this one says what to do and changes nothing", async () => {
  const d = await device(CLAUDE);
  await cutOff(d);
  const { paths } = d.at(CLAUDE);
  assert.equal(await overlap(d, () => {
    rmSync(paths.removingFile);
    d.k.keys.set("master-key", "ab".repeat(32));
  }), 1);
  assert.match(d.lines.join("\n"), /Not disconnected: .*Type \/onepeek-owl:disconnect again/);
  assert.ok(d.k.keys.has("master-key") && existsSync(paths.vaultFile));
});

for (const marker of ["left", "gone"] as const) {
  test(`two disconnects overlap and the key store stops answering, marker ${marker}: this one says so and changes nothing`, async () => {
    const d = await device(CLAUDE);
    await cutOff(d);
    const { paths } = d.at(CLAUDE);
    let before = {};
    assert.equal(await overlap(d, () => {
      d.k.locked.add("master-key");
      if (marker === "gone") rmSync(paths.removingFile);
      before = files(paths.root);
      delete (before as Record<string, string>)[paths.lockFile];
    }), 1);
    assert.match(d.lines.join("\n"), /key store is unavailable.*run the command again/);
    assert.deepEqual(files(paths.root), before);
  });
}

// Owl v3 (LLD 4c "Disconnect", F15): the server is told first, then key delete, token revoke and wipe.
const DISC = "/api/v1/connectors/ai-plugin/installs/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/disconnect";

test("disconnect order: the server is told first, then the key goes, the sign-in is revoked and the files are wiped", async () => {
  const d = await device(CLAUDE);
  assert.equal(await d.disconnect(), 0);
  const paths = d.server.seen.map((x) => x.path);
  assert.equal(d.server.disconnects, 1);
  assert.ok(paths.lastIndexOf(DISC) < paths.indexOf("/api/v1/oauth/revoke"), "disconnect call before the token revoke");
  assert.equal(d.k.keys.has("master-key"), false);
  assert.equal(d.revokes(), 1);
  clean(d);
});

for (const [name, fail] of [
  ["offline", { status: 0, network: true }],
  ["503", { status: 503, reason: "dependency_unavailable" }],
  ["429", { status: 429, reason: "rate_limited" }],
] as const) {
  test(`F15 disconnect while ${name}: marker and key stay, hooks stay quiet, the next start finishes it`, async () => {
    const d = await device(CLAUDE);
    const p = d.at(CLAUDE).paths;
    d.server.disconnectFail = fail;
    assert.equal(await d.disconnect(), 1);
    assert.ok(d.lines.some((l) => l.endsWith(OFFLINE)), d.lines.join("\n"));
    assert.ok(existsSync(p.removingFile) && existsSync(p.vaultFile) && d.k.keys.has("master-key"));
    assert.equal(d.revokes(), 0);
    for (const e of ["UserPromptSubmit", "Stop"]) assert.equal(handle(ev(e), p, "/nowhere/drain.js", undefined, true), undefined, e);
    d.server.disconnectFail = undefined;
    assert.equal(await resumeDisconnect(d.at(CLAUDE), () => d.open(CLAUDE)), true);
    assert.equal(d.server.disconnects, 1);
    assert.equal(d.k.keys.has("master-key"), false);
    assert.equal(d.revokes(), 1);
    clean(d);
  });
}

for (const [status, reason] of [[401, "invalid_token"], [403, "key_revoked"], [403, "install_disconnected"]] as const) {
  test(`F15 a ${status} ${reason} after the disconnect call counts as done: key delete, revoke and wipe go on`, async () => {
    const d = await device(CLAUDE);
    d.server.disconnectFail = { status, reason };
    assert.equal(await d.disconnect(), 0);
    assert.equal(d.k.keys.has("master-key"), false);
    clean(d);
  });
}

test("F15 the next start resends a lost disconnect: a repeat (answer lost the first time) is safe", async () => {
  const d = await device(CLAUDE);
  const p = d.at(CLAUDE).paths;
  d.server.disconnectFail = { status: 502 };
  assert.equal(await d.disconnect(), 1);
  d.server.disconnectFail = undefined;
  assert.equal(await resumeDisconnect(d.at(CLAUDE), () => d.open(CLAUDE)), true);
  assert.equal(await resumeDisconnect(d.at(CLAUDE), () => d.open(CLAUDE)), false, "nothing left to finish");
  assert.equal(existsSync(p.removingFile), false);
  clean(d);
});

test("F15 SessionStart with a removing marker starts the drain with --finish-disconnect and says nothing", async () => {
  const d = await device(CLAUDE);
  const p = d.at(CLAUDE).paths;
  writeFileSync(p.removingFile, "");
  const seen = join(d.home, "argv.json");
  const script = join(d.home, "drain.mjs");
  writeFileSync(script, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.argv.slice(2)));`);
  assert.equal(handle(ev("SessionStart"), p, script, undefined, true), undefined);
  for (let i = 0; i < 100 && !existsSync(seen); i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(JSON.parse(readFileSync(seen, "utf8")), ["--finish-disconnect", "--tool=claude_code"]);
});

test("F15 the next start with the key already gone only wipes (cut off after the key delete)", async () => {
  const d = await device(CLAUDE);
  await cutOff(d);
  assert.equal(await resumeDisconnect(d.at(CLAUDE), () => d.open(CLAUDE)), true);
  clean(d);
});

test("disconnect wipes the job ledger and the items waiting for review", async () => {
  const d = await device(CLAUDE);
  const root = d.at(CLAUDE).paths.root;
  for (const dir of ["jobs", "review-waiting"]) {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, "x.json"), "{}");
  }
  assert.equal(await d.disconnect(), 0);
  clean(d);
});
