import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { COMMANDS, status, verify } from "../../src/cli/commands.js";
import { openCtx } from "../../src/cli/ctx.js";
import { send, drain } from "../../src/cli/engine.js";
import { readState, writeState } from "../../src/state/store.js";
import { runCommand, parseArgs } from "../../src/cli/cli.js";
import { addDrafts } from "../helpers/draft.js";
import { makeEnv, connectViaLoopback, freePort, NO_OS_STORE } from "../helpers/env.js";

const MIN = 60_000;
const out = (lines: string[]) => ({ line: (s: string) => void lines.push(s) });

test("test_hold_2_minutes", async () => {
  const env = await makeEnv();
  await env.add("s1");
  await send(env.ctx);
  assert.equal(env.server.accepted.length, 0);
  env.clock.now += 2 * MIN - 1;
  await send(env.ctx);
  assert.equal(env.server.accepted.length, 0);
  env.clock.now += 2;
  assert.equal(await send(env.ctx), "sent");
  assert.equal(env.server.accepted.length, 1);
});

test("test_discard_sends_content_free_entry", async () => {
  const env = await makeEnv();
  await env.add("s1");
  const id = env.ctx.spool.items()[0]!.id;
  env.ctx.spool.append({ t: "discard", id, at: env.clock.now });
  await send(env.ctx);
  const r = env.server.accepted[0]!.record;
  assert.deepEqual([r.kind, r.insight, r.usage], ["discarded", undefined, undefined]);
  assert.ok(!env.server.allBodies.includes("stale prices"));
});

test("a draft without its install's id (v2), or of another install, is never sent", async () => {
  const env = await makeEnv();
  await addDrafts(env.ctx, ["old"], { bound: false });
  const d = env.ctx.spool.items()[0]!.draft!;
  env.ctx.spool.append({ t: "pending", id: "other", at: env.clock.now, eligible_at: env.clock.now, draft: d, install_id: "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee" });
  env.clock.now += 11 * MIN;
  assert.equal(await send(env.ctx), "idle");
  assert.equal(env.server.accepted.length, 0);
});

test("drain sends what waits, waiting out the hold", async () => {
  const env = await makeEnv();
  await env.add("s1");
  await drain(env.ctx, async (ms) => void (env.clock.now += ms));
  assert.equal(env.server.accepted.length, 1);
});

test("test_expired_gap_after_7_days_offline_is_accepted", async () => {
  // the fake server enforces record_too_old and clock_ahead: a gap dated with the old draft's time would be refused (422)
  // and the refused gap would block the device with needs_reset
  const env = await makeEnv();
  await env.add("s1");
  env.clock.now += 9 * 86_400_000; // offline for more than 7 days
  assert.equal(await send(env.ctx), "sent");
  assert.equal(env.server.accepted.length, 1);
  const r = env.server.accepted[0]!.record;
  assert.equal(r.kind, "expired");
  assert.equal(r.created_at_device, new Date(env.clock.now).toISOString());
  assert.equal(env.ctx.controls().blocked, undefined);
});

test("server 422: record becomes a held gap at the same seq and later drafts are re-chained", async () => {
  const env = await makeEnv();
  await env.add("s1");
  await env.add("s2");
  env.clock.now += 11 * MIN;
  env.server.failNext = { status: 422, reason: "content_held", index: 0 };
  await send(env.ctx);
  const acc = env.server.accepted.map((e) => [e.record.seq, e.record.kind, e.record.reason_code]);
  assert.deepEqual(acc, [[1, "held", "content_held"], [2, "session", undefined]]);
  assert.equal(env.server.accepted[1]!.record.prev_hash, env.server.accepted[0]!.record_hash);
  assert.ok(verify(env.ctx, out([])));
});

test("five parallel helpers in one process keep strict seq and the install unblocked", async () => {
  const env = await makeEnv();
  for (let i = 0; i < 5; i++) await env.add("p" + i);
  const others = await Promise.all([0, 1, 2, 3, 4].map(() => openCtx({ paths: env.ctx.paths, now: () => env.clock.now, fetchImpl: env.server.fetch, toolHome: env.ctx.toolHome, ...NO_OS_STORE, info: env.ctx.info })));
  env.clock.now += 11 * MIN;
  env.ctx.saveVault({ ...env.ctx.vault(), access_expires_at: 0 }); // every helper needs a fresh token
  await Promise.all(others.map((c) => send(c)));
  assert.deepEqual(env.server.accepted.map((e) => e.record.seq), [1, 2, 3, 4, 5]);
  assert.ok(verify(env.ctx, out([])));
  assert.equal(env.server.refreshPresented.length, 1); // one refresher; the others reused the new token
  assert.equal(env.ctx.controls().blocked, undefined);
});

test("test_old_spool_entries_age_out", async () => {
  const env = await makeEnv();
  await env.add("s1");
  env.clock.now += 8 * 86_400_000; // offline for 8 days
  await send(env.ctx);
  const r = env.server.accepted[0]!.record;
  assert.equal(r.kind, "expired");
  assert.equal(r.reason_code, "record_too_old");
  assert.ok(!env.server.allBodies.includes("stale prices"));
});

test("test_broken_chain_stops_sending / revoked device", async () => {
  const env = await makeEnv();
  await env.add("s1");
  env.clock.now += 11 * MIN;
  env.server.revoked = true;
  assert.equal(await send(env.ctx), "stopped");
  const lines: string[] = [];
  status(env.ctx, out(lines));
  assert.ok(lines.some((l) => l.includes("This device was revoked")));
  env.server.revoked = false;
  const before = env.server.seen.length;
  assert.equal(await send(env.ctx), "stopped"); // stays stopped until reconnect
  assert.equal(env.server.seen.length, before);
});

test("server pause: hold and retry in 10 minutes", async () => {
  const env = await makeEnv();
  await env.add("s1");
  env.clock.now += 11 * MIN;
  env.server.paused = true;
  await send(env.ctx);
  assert.equal(env.server.accepted.length, 0);
  env.server.paused = false;
  assert.equal(await send(env.ctx), "wait");
  env.clock.now += 10 * MIN + 1;
  await send(env.ctx);
  assert.equal(env.server.accepted.length, 1);
});

test("5xx backs off with doubling delay", async () => {
  const env = await makeEnv();
  await env.add("s1");
  env.clock.now += 11 * MIN;
  env.server.failNext = { status: 503, reason: "unavailable" };
  await send(env.ctx);
  assert.equal(env.ctx.controls().failures, 1);
  assert.equal(env.ctx.controls().next_attempt_at, env.clock.now + 60_000);
});

test("test_refusal_never_retries_elsewhere", async () => {
  const env = await makeEnv({ connected: false });
  env.server.fetch = async (url, init) => {
    env.server.seen.push({ method: init.method, url, path: new URL(url).pathname, body: init.body ?? "" });
    return { status: 403, headers: { get: () => null }, text: async () => JSON.stringify({ reason_code: "key_revoked" }) };
  };
  const ctx = await openCtx({ paths: env.ctx.paths, now: () => env.clock.now, fetchImpl: env.server.fetch, ...NO_OS_STORE, info: env.ctx.info });
  env.ctx = ctx;
  const ok = await connectViaLoopback(env, true);
  assert.equal(ok, false);
  assert.deepEqual([...env.server.hosts], ["api.test.onepeek"]);
  assert.equal(ctx.vault().install, undefined); // nothing registered
  assert.ok(env.server.seen.length <= 3);
});

test("test_cli_has_no_content_arguments / test_no_log_now_command / test_controls_are_exactly_these", async () => {
  assert.deepEqual([...COMMANDS].sort(), ["connect", "off", "on", "pause", "resume", "setup", "status", "uninstall", "verify"]);
  assert.ok("error" in parseArgs(["status", "my insight text"]));
  assert.ok("error" in parseArgs(["log"]));
  assert.ok("error" in parseArgs(["pause", "--note=hello"]));
  assert.ok(!("error" in parseArgs(["pause", "--here"])));
  const env = await makeEnv({ connected: false });
  const lines: string[] = [];
  assert.equal(await runCommand(env.ctx, ["status", "extra words"], out(lines), "/x"), 2);
});

test("pause, resume, off, on: global and per project", async () => {
  const env = await makeEnv({ connected: false });
  const lines: string[] = [];
  await runCommand(env.ctx, ["pause"], out(lines), "/work/a");
  assert.equal(readState(env.ctx.paths.stateFile).global, "paused");
  await runCommand(env.ctx, ["resume"], out(lines), "/work/a");
  await runCommand(env.ctx, ["off", "--here"], out(lines), "/work/a");
  const st = readState(env.ctx.paths.stateFile);
  assert.equal(st.global, "on");
  assert.deepEqual(Object.values(st.projects), ["off"]);
  await runCommand(env.ctx, ["on", "--here"], out(lines), "/work/a");
  assert.deepEqual(readState(env.ctx.paths.stateFile).projects, {});
});

test("test_spool_edit_breaks_chain", async () => {
  const env = await makeEnv();
  for (const s of ["a", "b"]) await env.add(s);
  env.clock.now += 11 * MIN;
  await send(env.ctx);
  assert.ok(verify(env.ctx, out([])));
  // an attacker holding the key re-seals a signed record with an edited field: the chain check names the bad seq
  const { Spool } = await import("../../src/spool/index.js");
  const { readFileSync, writeFileSync: wf } = await import("node:fs");
  const evs = env.ctx.spool.events().events;
  const idx = evs.findIndex((e) => e.t === "signed");
  const ev = evs[idx] as Extract<(typeof evs)[number], { t: "signed" }>;
  ev.env.record.plugin_version = "9.9.9";
  wf(env.ctx.paths.spoolFile, "");
  const fresh = new Spool(env.ctx.paths.spoolFile, env.ctx.master);
  for (const e of evs) fresh.append(e);
  const lines: string[] = [];
  assert.equal(verify(env.ctx, out(lines)), false);
  assert.ok(lines[0]!.includes("breaks at seq 1"));
  // a plain byte edit of the file fails to open at all
  const raw = readFileSync(env.ctx.paths.spoolFile, "utf8").split("\n");
  raw[0] = raw[0]!.slice(0, 40) + (raw[0]![40] === "A" ? "B" : "A") + raw[0]!.slice(41);
  wf(env.ctx.paths.spoolFile, raw.join("\n"));
  const l2: string[] = [];
  assert.equal(verify(env.ctx, out(l2)), false);
  assert.ok(l2[0]!.includes("failed to open"));
});

test("DO_NOT_TRACK or the off flag stops sending", async () => {
  const env = await makeEnv();
  await env.add("s1");
  writeFileSync(join(env.ctx.paths.root, "off"), "");
  env.clock.now += 11 * MIN;
  assert.equal(await send(env.ctx), "idle");
});

test("local pause stops sending at once", async () => {
  const env = await makeEnv();
  await env.add("s1");
  env.clock.now += 11 * MIN;
  const st = readState(env.ctx.paths.stateFile);
  st.global = "paused";
  writeState(env.ctx.paths.stateFile, st);
  assert.equal(await send(env.ctx), "idle");
  assert.equal(env.server.accepted.length, 0);
});

test("the OAuth loopback closes a kept-alive browser connection, so the helper process can exit", async () => {
  const { waitForCallback } = await import("../../src/send/loopback.js");
  const { Agent, get } = await import("node:http");
  const port = await freePort();
  const done = waitForCallback(port, "S1", { webBase: "https://web.test.onepeek", timeoutMs: 5000 });
  const agent = new Agent({ keepAlive: true });
  const closed = new Promise<boolean>((resolve) => {
    const tryGet = (n: number): void => {
      const req = get({ host: "127.0.0.1", port, path: "/callback?code=C&state=S1", agent }, (res) => {
        res.resume();
        req.socket?.once("close", () => resolve(true));
      });
      req.on("error", () => (n > 0 ? setTimeout(() => tryGet(n - 1), 20) : resolve(false)));
    };
    tryGet(50);
  });
  const cb = await done;
  assert.equal(cb.code, "C");
  cb.reply({ result: "connected" });
  const timer = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000).unref());
  assert.equal(await Promise.race([closed, timer]), true, "the server must not keep the browser connection open");
  agent.destroy();
});

test("B7: the device label is built from OS and tool only, never the host name", async () => {
  const { deviceLabel } = await import("../../src/cli/commands.js");
  const { hostname } = await import("node:os");
  const l = deviceLabel();
  assert.match(l, /^(macOS|Windows|Linux) - Claude Code$/);
  // the contract pattern for device_name (ai-plugin.yaml) for every OS
  for (const os of ["darwin", "win32", "linux", "freebsd"]) assert.match(deviceLabel(os), /^[A-Za-z0-9 ._-]+$/);
  const h = (hostname().split(".")[0] ?? "").toLowerCase();
  assert.ok(h.length < 4 || !l.toLowerCase().includes(h));
});
