// The `choices` command: a page on this computer where the person chooses projects. One time, loopback only, own host and
// origin; a No deletes the project's waiting work. No browser is opened: the test is the browser.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseArgs } from "../../src/cli/cli.js";
import { connect, notConnected } from "../../src/cli/commands.js";
import { withLock } from "../../src/cli/lock.js";
import { choices } from "../../src/cli/choices.js";
import { choiceOf, setChoice } from "../../src/project/choices.js";
import { folderKey, projectOf } from "../../src/project/key.js";
import { servePage } from "../../src/send/page.js";
import { boundTo, orderFiles, readOrder, wipeAsk, type Binding } from "../../src/state/store.js";
import { boxOf, idOf, ready, saveReady, SHOP } from "../helpers/draft.js";
import { fakeBrowser, freePort, makeEnv, type Env } from "../helpers/env.js";

interface Got {
  status: number;
  html: string;
  headers: Record<string, unknown>;
}

/** One raw request, so the test sets Host and Origin itself. */
function hit(url: string, o: { method?: string; host?: string; origin?: string | undefined; body?: string; headers?: Record<string, string> } = {}): Promise<Got> {
  const u = new URL(url);
  const headers: Record<string, string> = { host: o.host ?? u.host, ...(o.method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}), ...o.headers };
  if (o.origin !== undefined) headers["origin"] = o.origin;
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port: u.port, path: u.pathname, method: o.method ?? "GET", headers, agent: false }, (res) => {
      let html = "";
      res.on("data", (d: Buffer) => (html += d.toString()));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, html, headers: res.headers }));
    });
    r.on("error", reject);
    r.end(o.body ?? "");
  });
}

const post = (url: string, body: string, over: Parameters<typeof hit>[1] = {}): Promise<Got> => hit(url, { method: "POST", origin: new URL(url).origin, body, ...over });
const owner = (env: Env): Binding => boundTo(env.ctx.paths)!;
const say = (env: Env): { line: (s: string) => void } => ({ line: (s) => void env.lines.push(s) });
const left = async (env: Env): Promise<string[]> => (await env.ctx.drafts.list(owner(env))).map((d) => d.id);
const spooled = (env: Env): string[] => env.ctx.spool.items().filter((i) => i.state === "pending").map((i) => i.id);

/** Connected, with an included plain folder `here` that has one waiting answer, and SHOP with another. */
async function world(): Promise<{ env: Env; dir: string; key: string }> {
  const env = await makeEnv();
  env.lines.length = 0;
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-page-")));
  const key = folderKey(dir);
  const here = setChoice(boxOf(env.ctx), { key, name: "here", path: dir, kind: "folder" }, true, env.clock.now);
  await saveReady(env.ctx, ready("a", env.clock.now, owner(env), choiceOf(boxOf(env.ctx), SHOP.key)!.ref), ready("h", env.clock.now, owner(env), here.ref));
  await env.add("b");
  return { env, dir, key };
}

/** Runs the command; `drive` gets the page's address as the browser does. */
async function run(env: Env, cwd: string, drive: (url: string) => Promise<void>, timeoutMs = 8000): Promise<boolean> {
  let driven: Promise<void> = Promise.reject(new Error("the page was never opened"));
  driven.catch(() => undefined);
  const ok = await choices(env.ctx, say(env), cwd, { timeoutMs, openUrl: (u) => void (driven = drive(u)) });
  await driven;
  return ok;
}

test("choices is a command, takes no content, and says so before a sign-in", async () => {
  assert.deepEqual(parseArgs(["choices"]), { cmd: "choices", here: false, reset: false });
  assert.ok("error" in parseArgs(["choices", "--yes"]));
  const env = await makeEnv({ connected: false });
  assert.equal(notConnected("choices", env.ctx.paths, say(env)), 1);
  assert.match(env.lines.join(), /Not connected/);
});

test("the page is served on loopback only, at a secret address, and closes itself after one answer", async () => {
  const { env, dir, key } = await world();
  let url = "";
  const ok = await run(env, dir, async (u) => {
    url = u;
    assert.match(u, /^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{32}$/);
    const page = await hit(u);
    assert.equal(page.status, 200);
    assert.match(page.html, /type="checkbox" name="p0" checked/);
    assert.equal(page.headers["cache-control"], "no-store");
    assert.equal(page.headers["referrer-policy"], "same-origin"); // no-referrer would turn the form's own Origin into "null"
    assert.ok(!page.html.includes("no-referrer"));
    assert.match(String(page.headers["content-security-policy"]), /default-src 'none'.*form-action 'self'.*frame-ancestors 'none'/);
    assert.match(String(page.headers["content-type"]), /text\/html; charset=utf-8/);
    assert.equal((await post(u, "view=0&p0=on&p1=on")).status, 200);
  });
  assert.equal(ok, true);
  assert.equal(choiceOf(boxOf(env.ctx), key)?.included, true);
  await assert.rejects(hit(url)); // nothing listens any more
  assert.ok(!env.lines.join().includes(url), "the address with the secret is never printed: Claude reads what is printed");
});

test("another host, another origin, no origin, a wrong secret and a big body change nothing", async () => {
  const { env, dir, key } = await world();
  await run(env, dir, async (u) => {
    const port = new URL(u).port;
    await hit(u);
    const no = "view=0";
    assert.equal((await hit(u, { host: "evil.test" })).status, 404);
    assert.equal((await hit(u, { host: `localhost:${port}` })).status, 404);
    assert.equal((await post(u, no, { host: `evil.test:${port}` })).status, 404);
    for (const origin of ["https://evil.test", "null", `http://localhost:${port}`, undefined]) assert.equal((await post(u, no, { origin })).status, 403, String(origin));
    assert.equal((await post(u, no, { headers: { "sec-fetch-site": "cross-site" } })).status, 403);
    assert.equal((await post(u.slice(0, -1) + "!", no)).status, 404);
    assert.equal((await hit(u, { method: "PUT" })).status, 405);
    assert.equal((await post(u, `view=0&x=${"x".repeat(200_000)}`)).status, 413);
    assert.equal(choiceOf(boxOf(env.ctx), key)?.included, true);
    assert.equal((await post(u, "view=0&p0=on&p1=on")).status, 200); // none of these used the page up
  });
  assert.deepEqual((await left(env)).sort(), [idOf("a"), idOf("h")].sort());
});

test("a No on the page deletes that project's waiting work, and only that", async () => {
  const { env, dir, key } = await world();
  const ok = await run(env, dir, async (u) => {
    const { html } = await hit(u);
    assert.match(html, /name="p1" checked/);
    const said = await post(u, "view=0&p1=on");
    assert.match(said.html, /Saved/);
    assert.ok(!said.html.includes("could not be deleted"));
  });
  assert.equal(ok, true);
  assert.equal(choiceOf(boxOf(env.ctx), key)?.included, false);
  assert.deepEqual(await left(env), [idOf("a")]);
  assert.deepEqual(spooled(env), [idOf("b")]);
});

test("a No deletes the project's unsent work in the spool too", async () => {
  const { env, dir } = await world();
  await run(env, dir, async (u) => {
    await hit(u);
    await post(u, "view=0&p0=on");
  });
  assert.deepEqual(spooled(env), []);
  assert.deepEqual(await left(env), [idOf("h")]);
});

test("work that cannot be deleted is told on the page and in the terminal, the No stays, and nothing is sent first", async () => {
  const { env, dir, key } = await world();
  (env.ctx.drafts as unknown as { deleteAll: () => Promise<void> }).deleteAll = async () => {
    throw new Error("drafts are busy");
  };
  const ok = await run(env, dir, async (u) => {
    await hit(u);
    assert.match((await post(u, "view=0&p1=on")).html, /could not be deleted/);
  });
  assert.equal(ok, false);
  assert.match(env.lines.join(), /could not be deleted/);
  assert.equal(choiceOf(boxOf(env.ctx), key)?.included, false);
  assert.equal(readOrder(orderFiles(env.ctx.paths)[0]!)?.reason, "project_off");
});

test("a throw while deleting is told, and saving the page again deletes what is left", async () => {
  const { env, dir } = await world();
  const blocked = join(env.ctx.paths.root, "orders");
  writeFileSync(blocked, "in the way"); // the order cannot be saved
  assert.equal(await run(env, dir, async (u) => {
    await hit(u);
    assert.match((await post(u, "view=0&p1=on")).html, /could not be deleted/);
  }), false);
  rmSync(blocked);
  assert.equal(await run(env, dir, async (u) => {
    await hit(u);
    await post(u, "view=0&p1=on");
  }), true);
  assert.deepEqual(await left(env), [idOf("a")]);
});

test("a choice that cannot be saved is told, never shown as saved", async () => {
  const { env, dir } = await world();
  assert.equal(await run(env, dir, async (u) => {
    await hit(u);
    chmodSync(join(env.ctx.paths.root, "ask", "choices"), 0o500);
    const r = await post(u, "view=0&p1=on");
    assert.equal(r.status, 500);
    assert.ok(!r.html.includes("Saved"));
  }), false);
  assert.match(env.lines.join(), /not .*saved/i);
});

test("the delete waits for the lock", async () => {
  const { env, dir } = await world();
  let open!: () => void;
  const held = withLock(env.ctx.paths.lockFile, () => new Promise<void>((r) => (open = r)));
  await run(env, dir, async (u) => {
    await hit(u);
    let answered = false;
    const saving = post(u, "view=0&p1=on").then(() => (answered = true));
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(answered, false);
    assert.equal((await left(env)).length, 2);
    open();
    await saving;
  });
  await held;
  assert.deepEqual(await left(env), [idOf("a")]);
});

test("nobody answers: the page closes and nothing changes", async () => {
  const { env, dir, key } = await world();
  let url = "";
  assert.equal(await run(env, dir, async (u) => void (url = u), 150), false);
  await assert.rejects(hit(url));
  assert.equal(choiceOf(boxOf(env.ctx), key)?.included, true);
  assert.match(env.lines.join(), /closed/i);
});

test("no browser: it says so, prints no address and stops", async () => {
  const { env, dir } = await world();
  let url = "";
  const ok = await choices(env.ctx, say(env), dir, { timeoutMs: 8000, openUrl: async (u) => {
    url = u;
    return false;
  } });
  assert.equal(ok, false);
  assert.match(env.lines.join(), /browser/);
  assert.ok(!env.lines.join().includes(new URL(url).pathname));
  await assert.rejects(hit(url));
});

test("no yes to insights, or nothing to choose: no page is opened", async () => {
  const opened: string[] = [];
  const none = await makeEnv({ summaries: false });
  none.lines.length = 0;
  assert.equal(await choices(none.ctx, say(none), tmpdir(), { openUrl: (u) => void opened.push(u) }), false);
  assert.match(none.lines.join(), /yes/);
  const env = await makeEnv();
  env.lines.length = 0;
  rmSync(join(env.ctx.paths.root, "ask", "choices"), { recursive: true });
  assert.equal(await choices(env.ctx, say(env), "/", { openUrl: (u) => void opened.push(u) }), false);
  assert.match(env.lines.join(), /no project/i);
  assert.deepEqual(opened, []);
});

test("a disconnect while the page is open: it answers no more and leaves nothing behind", async () => {
  const { env, dir } = await world();
  await run(env, dir, async (u) => {
    await hit(u);
    writeFileSync(env.ctx.paths.disconnectedFile, "1");
    wipeAsk(env.ctx.paths);
    assert.equal((await post(u, "view=0&p0=on")).status, 410);
  }, 600);
  assert.equal(existsSync(join(env.ctx.paths.root, "ask")), false);
});

test("another account connects while the page is open: the old page writes nothing", async () => {
  const { env, dir, key } = await world();
  await run(env, dir, async (u) => {
    await hit(u);
    env.server.accountEmail = "other@example.test";
    env.server.accountRef = "acct-2";
    const port = await freePort();
    assert.ok((await connect(env.ctx, say(env), { reset: true, port, timeoutMs: 8000, openUrl: fakeBrowser(port, (st) => `code=CODE&state=${st}`).open })).ok);
    const { writeBinding } = await import("../../src/state/store.js");
    writeBinding(env.ctx.paths, { ...owner(env), consent: true, consentVersion: "v1" });
    assert.equal((await post(u, "view=0&p0=on&p1=on")).status, 410);
  }, 3000);
  assert.equal(choiceOf(boxOf(env.ctx), key), undefined);
});

test("a real folder in a repository is offered as its project", async () => {
  const { env } = await world();
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-page-")));
  mkdirSync(join(dir, "plain"));
  await run(env, join(dir, "plain"), async (u) => {
    assert.match((await hit(u)).html, /name="p0"> plain</);
    await post(u, "view=0&p0=on&p1=on&p2=on");
  });
  assert.equal(choiceOf(boxOf(env.ctx), projectOf(join(dir, "plain"))!.key)?.included, true);
});

test("the server closes even when the page's own code throws", async () => {
  let url = "";
  const end = await servePage(() => {
    throw new Error("x");
  }, "/s", { timeoutMs: 300, open: async (u) => {
    url = u;
    assert.equal((await hit(u)).status, 500);
    return true;
  } });
  assert.equal(end, "timeout");
  await assert.rejects(hit(url));
});

test("a No while the helper is busy is an order: the project's waiting work goes before anything is sent, also after a Yes", async () => {
  const { env, dir, key } = await world();
  const { send } = await import("../../src/cli/engine.js");
  writeFileSync(env.ctx.paths.lockFile, `${process.pid}-abcdef`);
  await run(env, dir, async (u) => {
    await hit(u);
    const r = post(u, "view=0&p1=on");
    for (let n = 0; n < 100 && orderFiles(env.ctx.paths).length === 0; n++) await new Promise((r2) => setTimeout(r2, 50));
    assert.equal(readOrder(orderFiles(env.ctx.paths)[0]!)?.projects?.length, 1); // saved while the lock is held
    rmSync(env.ctx.paths.lockFile);
    await r;
  });
  setChoice(boxOf(env.ctx), { key, name: "here", path: dir, kind: "folder" }, true, env.clock.now);
  assert.deepEqual(await left(env), [idOf("a")]);
  await send(env.ctx);
  assert.ok(!env.ctx.spool.items().some((i) => i.id === idOf("h")));
});
