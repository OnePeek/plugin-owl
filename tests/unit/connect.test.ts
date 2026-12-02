// The connect flow (UC-PLG-001, decision 198): no terminal question, the summaries answer from the install registration,
// the loopback held until registration and then sent on to the web app's done page, and one result line.
import assert from "node:assert/strict";
import { hostname } from "node:os";
import { test } from "node:test";
import { connect, deviceLabel, resultLine, shownEmail, status, type ConnectResult } from "../../src/cli/commands.js";
import { ingest, send } from "../../src/cli/engine.js";
import { doneUrl, waitForCallback, type Callback } from "../../src/send/loopback.js";
import { fakeBrowser, freePort, makeEnv, WEB } from "../helpers/env.js";
import { sampleTranscript } from "../helpers/sample.js";

const GOOD = JSON.stringify({ summary: "Found a race between cache invalidation and refill that served stale prices after bulk updates, and fixed it by versioning cache entries.", task_type: "bugfix", decisions: ["Chose versioned cache entries over a global lock because writes are rare and a lock blocked the nightly job."], skills: ["TypeScript", "cache invalidation"] });

/** Drive connect with a fake browser that answers the loopback with `query` (state filled in). */
async function run(query: (state: string) => string, o: { email?: string; consent?: boolean; holdMs?: number; installLimit?: boolean } = {}): Promise<{ r: ConnectResult; lines: string[]; urls: string[]; locations: string[]; env: Awaited<ReturnType<typeof makeEnv>> }> {
  const env = await makeEnv({ connected: false, summariser: async () => GOOD });
  if (o.email !== undefined) env.server.accountEmail = o.email;
  if (o.consent !== undefined) env.server.consent = o.consent;
  env.server.installLimit = o.installLimit ?? false;
  const port = await freePort();
  const lines: string[] = [];
  const b = fakeBrowser(port, query);
  const r = await connect(env.ctx, { line: (s) => void lines.push(s) }, { port, timeoutMs: 8000, ...(o.holdMs !== undefined ? { holdMs: o.holdMs } : {}), openUrl: b.open });
  for (let n = 0; n < 100 && b.seen.locations.length === 0; n++) await new Promise((res) => setTimeout(res, 20));
  return { r, lines, urls: b.seen.urls, locations: b.seen.locations, env };
}

const done = (q: string): string => `${WEB}/connect-device/done?${q}`;

test("connect returns the person's own account email from the token reply, and status shows it again", async () => {
  const x = await run((st) => `code=CODE&state=${st}`);
  assert.ok(x.r.ok);
  assert.equal(x.r.email, "me@example.test");
  const out: string[] = [];
  status(x.env.ctx, { line: (s) => void out.push(s) });
  assert.ok(out[0]?.startsWith("Connected as me@example.test;"), out[0]);
});

test("an account email that is not a plain email (escapes, spaces) is never printed or kept", async () => {
  for (const bad of ["\u001b[2Jme@example.test", "me @example.test", "x".repeat(250) + "@a.io", "", "not-an-email"]) assert.equal(shownEmail(bad), undefined, JSON.stringify(bad));
  assert.equal(shownEmail(42), undefined);
  assert.equal(shownEmail("first.last+tag@sub.example.test"), "first.last+tag@sub.example.test");
  const x = await run((st) => `code=CODE&state=${st}`, { email: "\u001b]0;pwned\u0007me@example.test" });
  assert.ok(x.r.ok);
  assert.equal(x.r.email, undefined);
  assert.ok(!resultLine([x.r]).includes("\u001b"));
  assert.equal(resultLine([x.r]), "Connected to your OnePeek account. Logging is on for Claude Code.");
  assert.equal(x.env.ctx.vault().account_email, undefined);
});

test("docs#364: authorize carries device_label = the generic OS and tool label, never the host name", async () => {
  const x = await run((st) => `code=CODE&state=${st}`);
  const label = new URL(x.urls[0] as string).searchParams.get("device_label");
  assert.equal(label, deviceLabel());
  assert.match(label ?? "", /^[A-Za-z0-9 ._-]{1,64}$/); // the contract pattern
  const h = (hostname().split(".")[0] ?? "").toLowerCase();
  assert.ok(h.length < 4 || !(label ?? "").toLowerCase().includes(h));
});

test("docs#364: Cancel on the page (error=access_denied) stops connect once, registers nothing, and the browser lands on the cancelled page", async () => {
  const x = await run((st) => `error=access_denied&state=${st}&iss=x`);
  assert.equal(x.r.ok, false);
  assert.equal(x.r.cancelled, true);
  assert.equal(x.urls.length, 1, "no retry: the browser is opened once");
  assert.deepEqual(x.locations, [done("result=cancelled&tool=claude_code")]);
  assert.equal(x.env.server.installBody, undefined);
  assert.equal(x.env.ctx.vault().install, undefined);
});

test("test_consent_from_install_response: the stored answer comes back as summaries_consent; yes builds an insight, no sends zero insight fields", async () => {
  for (const answer of [true, false]) {
    const x = await run((st) => `code=CODE&state=${st}`, { consent: answer });
    assert.ok(x.r.ok);
    const body = x.env.server.installBody ?? {};
    assert.equal("consent_text" in body, false, "no consent_text on the wire");
    assert.equal("consent_version" in body, false, "no consent_version on the wire");
    assert.equal(x.env.ctx.controls().summaries_consent, answer);
    x.env.addSession("s1", sampleTranscript());
    await ingest(x.env.ctx);
    x.env.clock.now += 11 * 60_000;
    await send(x.env.ctx);
    assert.equal(x.env.server.accepted.length, 1);
    if (answer) assert.ok(x.env.server.accepted[0]!.record.insight, "yes: an insight is built and sent");
    else {
      assert.equal(x.env.server.accepted[0]!.record.insight, undefined);
      assert.ok(!x.env.server.allBodies.includes('"insight"'), "no: zero insight fields on the wire");
    }
  }
});

test("test_consent_from_install_response: a missing or non-boolean summaries_consent counts as no", async () => {
  const env = await makeEnv({ connected: false });
  const orig = env.server.fetch;
  env.server.fetch = async (url, init) => {
    const r = await orig(url, init);
    if (!url.endsWith("/installs")) return r;
    const t = JSON.parse(await r.text()) as Record<string, unknown>;
    t["summaries_consent"] = "yes";
    return { status: r.status, headers: r.headers, text: () => Promise.resolve(JSON.stringify(t)) };
  };
  env.ctx.fetchImpl = env.server.fetch;
  const port = await freePort();
  const r = await connect(env.ctx, { line: () => undefined }, { port, timeoutMs: 8000, openUrl: fakeBrowser(port, (st) => `code=CODE&state=${st}`).open });
  assert.ok(r.ok);
  assert.equal(env.ctx.controls().summaries_consent, false);
});

test("test_loopback_redirects_to_done_page: connected, failed with a reason, and next/tool carried", async () => {
  const ok = await run((st) => `code=CODE&state=${st}`);
  assert.deepEqual(ok.locations, [done("result=connected&tool=claude_code")]);
  const noCode = await run((st) => `state=${st}`);
  assert.deepEqual(noCode.locations, [done("result=failed&reason=sign_in&tool=claude_code")]);
  assert.equal(noCode.r.why, "sign-in did not finish");
  const badCode = await run((st) => `code=WRONG&state=${st}`);
  assert.deepEqual(badCode.locations, [done("result=failed&reason=sign_in&tool=claude_code")]);
  const limit = await run((st) => `code=CODE&state=${st}`, { installLimit: true });
  assert.deepEqual(limit.locations, [done("result=failed&reason=install_limit&tool=claude_code")]);
  assert.equal(limit.env.ctx.vault().install, undefined);
  const wrongState = await run(() => `code=CODE&state=OTHER`);
  assert.deepEqual(wrongState.locations, [done("result=failed&reason=sign_in&tool=claude_code")], "a state that does not match is answered by the listener itself");
  assert.equal(doneUrl(WEB, { result: "connected", tool: "codex", next: "cursor" }), done("result=connected&tool=codex&next=cursor"));
  assert.equal(doneUrl(WEB, { result: "connected", reason: "timeout", tool: "<x>" }), done("result=connected"), "reason only with failed; no free text");
});

test("test_loopback_redirects_to_done_page: the browser request is held until the plug-in replies", async () => {
  const port = await freePort();
  const waiting = waitForCallback(port, "S1", { webBase: WEB, timeoutMs: 5000 });
  let answered = false;
  let location = "";
  const browser = (async () => {
    for (let n = 0; n < 60; n++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/callback?code=C&state=S1`, { redirect: "manual" });
        answered = true;
        location = res.headers.get("location") ?? "";
        assert.equal(res.status, 302);
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 30));
      }
    }
  })();
  const cb: Callback = await waiting;
  assert.equal(cb.code, "C");
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(answered, false, "still held while registration runs");
  cb.reply({ result: "connected", tool: "codex" });
  await browser;
  assert.equal(location, done("result=connected&tool=codex"));
});

test("test_loopback_redirects_to_done_page: the hold is capped; past the cap the browser gets the timeout page and nothing is kept", async () => {
  const port = await freePort();
  const waiting = waitForCallback(port, "S1", { webBase: WEB, timeoutMs: 5000, holdMs: 150 });
  const t0 = Date.now();
  const browser = (async (): Promise<string> => {
    for (let n = 0; n < 60; n++) {
      try {
        return (await fetch(`http://127.0.0.1:${port}/callback?code=C&state=S1`, { redirect: "manual" })).headers.get("location") ?? "";
      } catch {
        await new Promise((r) => setTimeout(r, 30));
      }
    }
    return "";
  })();
  const cb = await waiting;
  assert.equal(await browser, done("result=failed&reason=timeout"));
  assert.ok(Date.now() - t0 < 3000);
  assert.equal(cb.expired(), true);
  cb.reply({ result: "connected" }); // a late reply changes nothing
  // the real default cap is 30 s (UC-PLG-001 step 6)
  assert.equal((await import("../../src/send/loopback.js")).HOLD_MS, 30_000);
  // in connect: a registration that ends after the cap is not kept
  const env = await makeEnv({ connected: false });
  const slow = env.server.fetch;
  env.ctx.fetchImpl = async (url, init) => {
    if (url.endsWith("/installs")) await new Promise((r) => setTimeout(r, 300));
    return slow(url, init);
  };
  const p2 = await freePort();
  const b = fakeBrowser(p2, (st) => `code=CODE&state=${st}`);
  const r = await connect(env.ctx, { line: () => undefined }, { port: p2, timeoutMs: 8000, holdMs: 100, openUrl: b.open });
  assert.equal(r.ok, false);
  assert.equal(r.why, "the request timed out");
  assert.equal(env.ctx.vault().install, undefined);
  for (let n = 0; n < 50 && b.seen.locations.length === 0; n++) await new Promise((res) => setTimeout(res, 20));
  assert.deepEqual(b.seen.locations, [done("result=failed&reason=timeout&tool=claude_code")]);
});

test("test_quiet_output_one_line: connect prints nothing itself; one extra line (the URL) only when no browser opens", async () => {
  const x = await run((st) => `code=CODE&state=${st}`);
  assert.deepEqual(x.lines, []);
  assert.equal(resultLine([x.r]), "Connected as me@example.test. Logging is on for Claude Code.");
  const env = await makeEnv({ connected: false });
  const port = await freePort();
  const b = fakeBrowser(port, (st) => `code=CODE&state=${st}`);
  const lines: string[] = [];
  const r = await connect(env.ctx, { line: (s) => void lines.push(s) }, { port, timeoutMs: 8000, openUrl: (u) => (b.open(u), false) });
  assert.ok(r.ok);
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? "", /^Open this page in your browser to connect Claude Code: https:\/\/api\.test\.onepeek\/api\/v1\/oauth\/authorize\?/);
});
