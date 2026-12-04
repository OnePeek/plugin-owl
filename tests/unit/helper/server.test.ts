// The helper's Server port over HTTP against the fake OnePeek server: heartbeat answer, 401 refresh then needs_signin,
// 429 Retry-After, 403 install_disconnected ends the install, and the signed disconnect call. Invented data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { HttpServer, parseAnswer } from "../../../src/helper/server.js";
import type { HeartbeatBody } from "../../../src/helper/ports.js";
import { makeEnv } from "../../helpers/env.js";

const body: HeartbeatBody = { state: "working", plugin_version: "0.3.0", due_jobs: 1, gave_up_jobs: 0, waiting_review: 0 };

test("server: a heartbeat goes signed to its path and returns the parsed answer", async () => {
  const env = await makeEnv();
  const end = await new HttpServer(env.ctx).heartbeat(body);
  assert.equal(end.kind, "ok");
  if (end.kind === "ok") assert.equal(end.answer.project_key, env.server.projectKey);
  assert.deepEqual(env.server.heartbeats, [body]);
  assert.ok(env.server.seen.some((s) => s.path.endsWith(`/installs/${env.server.installId}/heartbeat`)));
});

test("server: 429 waits Retry-After; 5xx is offline; 401 after a refresh is needs_signin", async () => {
  const env = await makeEnv();
  const s = new HttpServer(env.ctx);
  env.server.heartbeatFail = { status: 429, reason: "rate_limited", retryAfter: 120 };
  assert.deepEqual(await s.heartbeat(body), { kind: "wait", retryAfterMs: 120_000 });
  env.server.heartbeatFail = { status: 503 };
  assert.deepEqual(await s.heartbeat(body), { kind: "offline" });
  env.server.heartbeatFail = { status: 401, reason: "invalid_token" };
  const before = env.server.refreshPresented.length;
  assert.deepEqual(await s.heartbeat(body), { kind: "needs_signin" });
  assert.equal(env.server.refreshPresented.length, before + 1, "one refresh, then needs_signin");
});

test("server: 403 install_disconnected ends the install: blocked disconnected, unsent work deleted", async () => {
  const env = await makeEnv();
  env.add("d1");
  env.server.disconnected = true;
  assert.deepEqual(await new HttpServer(env.ctx).heartbeat(body), { kind: "disconnected" });
  assert.equal(env.ctx.controls().blocked, "disconnected");
  assert.equal(env.ctx.spool.items().filter((i) => i.state === "pending").length, 0);
});

test("server: disconnect is a signed empty POST; a repeat is done too", async () => {
  const env = await makeEnv();
  const s = new HttpServer(env.ctx);
  assert.deepEqual(await s.disconnect(), { kind: "done" });
  assert.deepEqual(await s.disconnect(), { kind: "done" });
  assert.equal(env.server.disconnects, 2);
  assert.equal(env.server.seen.filter((x) => x.path.endsWith("/disconnect")).every((x) => x.body === ""), true);
});

test("server: a malformed answer is no answer", () => {
  assert.equal(parseAnswer({ project_key: "short", server_time: "2026-12-04T00:00:00Z", server_date: "2026-12-04", projects: [], acked_job_ids: [] }), undefined);
  assert.equal(parseAnswer({ project_key: "k".repeat(43), server_time: "2026-12-04T00:00:00Z", server_date: "2026-12-04", projects: [{ project_ref: "x" }], acked_job_ids: [] }), undefined);
  assert.ok(parseAnswer({ project_key: "k".repeat(43), server_time: "2026-12-04T00:00:00Z", server_date: "2026-12-04", projects: [], acked_job_ids: [] }));
});

test("vault: connect keeps the project key from the register answer, in the vault only", async () => {
  const env = await makeEnv();
  assert.equal(env.ctx.vault().project_key, env.server.projectKey);
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const { join } = await import("node:path");
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  for (const f of walk(env.ctx.paths.root)) assert.ok(!readFileSync(f, "utf8").includes(env.server.projectKey), `plain in ${f}`);
  await new HttpServer(env.ctx).heartbeat(body);
  assert.ok(!env.server.heartbeats.some((h) => JSON.stringify(h).includes(env.server.projectKey)), "never sent back");
});
