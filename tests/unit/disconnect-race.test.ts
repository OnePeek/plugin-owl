// /onepeek-disconnect and a second connect while something older is still running: the older work saves nothing, so the
// device never ends on the wrong account or with data no key can open. Fake servers and loopback only: no browser is opened.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { connect, uninstall, type ConnectResult } from "../../src/cli/commands.js";
import { openCtx, type Ctx } from "../../src/cli/ctx.js";
import { ingest } from "../../src/cli/engine.js";
import type { Exec } from "../../src/keystore/os.js";
import { pathsFor, type Paths } from "../../src/paths.js";
import { connectViaLoopback, fakeBrowser, freePort, makeEnv, NO_OS_STORE, WEB } from "../helpers/env.js";
import { FakeServer } from "../helpers/fake.js";
import { GOOD_SUMMARY } from "../helpers/helper-proc.js";
import { sampleTranscript } from "../helpers/sample.js";

const quiet = { line: (): void => undefined };
type Store = Pick<Parameters<typeof openCtx>[0] & object, "platform" | "exec">;

/** A keychain whose delete does nothing (locked, or access refused): the key outlives a disconnect. */
function stuckKeychain(): Store {
  let key: string | undefined;
  const exec: Exec = async (_cmd, args, stdin) => {
    if (args[0] === "-i") key = /-w ([0-9a-f]{64})/.exec(stdin ?? "")?.[1];
    if (args[0] === "find-generic-password") return key ? { ok: true, out: key } : { ok: false, out: "", code: 44 };
    return { ok: args[0] === "-i", out: "" };
  };
  return { platform: "darwin", exec };
}

interface Attempt {
  ctx: Ctx;
  server: FakeServer;
  seen: { urls: string[]; locations: string[] };
  /** The person presses Connect on this attempt's page; resolves when the attempt has ended. */
  finish(): Promise<ConnectResult>;
}

/** One connect run under its own account, stopped while its page is open. */
async function attempt(paths: Paths, who: string, store: Store): Promise<Attempt> {
  const server = new FakeServer();
  server.accountEmail = `${who}@example.test`;
  server.installId = `${who}${"0".repeat(7)}-bbbb-4ccc-8ddd-eeeeeeeeeeee`;
  const ctx = await openCtx({ paths, fetchImpl: server.fetch, info: { env: "prod", apiBase: server.base, webBase: WEB, pluginVersion: "0.1.0" }, ...store });
  const port = await freePort();
  const b = fakeBrowser(port, (st) => `code=CODE&state=${st}`);
  let url = "";
  let open = (): void => undefined;
  const pageOpen = new Promise<void>((r) => (open = r));
  const run = connect(ctx, quiet, { port, timeoutMs: 8000, openUrl: (u) => {
    url = u;
    open();
  } });
  await Promise.race([pageOpen, run]);
  return { ctx, server, seen: b.seen, finish: async () => {
    b.open(url);
    const r = await run;
    for (let i = 0; i < 40 && b.seen.locations.length === 0; i++) await new Promise((x) => setTimeout(x, 25));
    return r;
  } };
}

/** What a new command on this device reads: the account, the install and its key. */
async function device(paths: Paths, store: Store): Promise<unknown> {
  const v = (await openCtx({ paths, ...store })).vault();
  return { email: v.account_email, install: v.install?.install_id, pem: v.install?.private_pem, refresh: v.refresh_token };
}

function assertDropped(a: Attempt, r: ConnectResult): void {
  assert.equal(r.ok, false);
  assert.ok(a.server.seen.some((s) => s.path === "/api/v1/oauth/revoke" && new URLSearchParams(s.body).get("token") === "RT-1"), "its sign-in is revoked");
  assert.match(a.seen.locations[0] ?? "", /result=failed/);
}

const newPaths = (): Paths => pathsFor(join(mkdtempSync(join(tmpdir(), "owl-race-")), "worklog"));

for (const [name, store] of [["key removed", () => NO_OS_STORE], ["key could not be removed", stuckKeychain]] as const) {
  test(`A starts, disconnect, B connects, A finishes: B's account, key and install stay (${name})`, async () => {
    const paths = newPaths();
    const st: Store = store();
    const a = await attempt(paths, "a", st);
    await uninstall(a.ctx, quiet);
    const b = await attempt(paths, "b", st);
    assert.equal((await b.finish()).ok, true);
    const before = await device(paths, st);
    assertDropped(a, await a.finish());
    assert.deepEqual(await device(paths, st), before);
    assert.match(JSON.stringify(before), /b@example\.test/);
  });

  test(`A starts, disconnect, B starts, A finishes first: A is not saved and B still connects (${name})`, async () => {
    const paths = newPaths();
    const st: Store = store();
    const a = await attempt(paths, "a", st);
    await uninstall(a.ctx, quiet);
    const b = await attempt(paths, "b", st);
    assertDropped(a, await a.finish());
    assert.equal(existsSync(paths.vaultFile), false);
    assert.equal((await b.finish()).ok, true);
    assert.match(JSON.stringify(await device(paths, st)), /b@example\.test/);
  });
}

for (const first of ["a", "b"] as const) {
  test(`two attempts in parallel, ${first} finishes first: only the newer one (B) is saved`, async () => {
    const paths = newPaths();
    const a = await attempt(paths, "a", NO_OS_STORE);
    const b = await attempt(paths, "b", NO_OS_STORE);
    if (first === "a") assertDropped(a, await a.finish());
    const rb = await b.finish();
    assert.equal(rb.ok, true);
    const before = await device(paths, NO_OS_STORE);
    if (first === "b") assertDropped(a, await a.finish());
    assert.deepEqual(await device(paths, NO_OS_STORE), before);
    assert.match(JSON.stringify(before), /b@example\.test/);
  });
}

test("A finishes after a disconnect with no B: nothing is saved, and connect works afterwards", async () => {
  const paths = newPaths();
  const a = await attempt(paths, "a", NO_OS_STORE);
  await uninstall(a.ctx, quiet);
  assertDropped(a, await a.finish());
  assert.equal(existsSync(paths.vaultFile), false);
  const b = await attempt(paths, "b", NO_OS_STORE);
  assert.equal((await b.finish()).ok, true);
});

for (const step of ["summary", "unreadable log"] as const) {
  for (const then of ["gone", "reconnected", "changed"] as const) {
    test(`install ${then} during the helper's ${step} step: no record is written`, async () => {
      const env = await makeEnv({ summariser: async () => GOOD_SUMMARY });
      const meanwhile = async (): Promise<void> => {
        if (then === "changed") {
          // the same key, another install (connect --reset)
          const v = env.ctx.vault();
          env.ctx.saveVault({ ...v, install: { ...v.install!, install_id: "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee" } });
          return;
        }
        await uninstall(env.ctx, quiet);
        if (then === "reconnected") assert.equal(await connectViaLoopback({ ...env, ctx: await fresh() }, true), true);
      };
      const fresh = (): Promise<Ctx> => openCtx({ paths: env.ctx.paths, fetchImpl: env.server.fetch, info: env.ctx.info, now: () => env.clock.now, ...NO_OS_STORE });
      env.addSession("s1", sampleTranscript());
      let running: Promise<void> | undefined;
      if (step === "summary") env.ctx.summariser = async () => {
        await meanwhile();
        return GOOD_SUMMARY;
      };
      // uninstall takes the lock at once, so the helper's write of the held entry has to wait behind it
      else env.ctx.adapter = { ...env.ctx.adapter, parse: () => {
        running = meanwhile();
        return { ok: false, reason: "unsupported_format" };
      } };
      const rep = await ingest(env.ctx);
      await running;
      assert.deepEqual([rep.processed, rep.skipped], [0, 1]);
      assert.equal(existsSync(env.ctx.paths.spoolFile), false);
      if (then === "gone") assert.deepEqual(readdirSync(env.ctx.paths.root), ["disconnected"]);
      if (then === "gone") assert.equal(await connectViaLoopback({ ...env, ctx: await fresh() }, true), true);
      assert.equal(await uninstall(await fresh(), quiet), true);
      assert.deepEqual(readdirSync(env.ctx.paths.root), ["disconnected"]);
    });
  }
}
