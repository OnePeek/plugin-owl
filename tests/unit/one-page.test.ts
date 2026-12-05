// One connect page at a time (AIP-C3, UC-PLG-001): a connect that finds another one waiting for the browser opens no page,
// says so once and ends as that one ends. Throwaway roots, fake servers and fake openers only: no browser is ever opened.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { connect, resultLine, uninstall, type ConnectOpts, type ConnectResult } from "../../src/cli/commands.js";
import { openCtx } from "../../src/cli/ctx.js";
import { withLock } from "../../src/cli/lock.js";
import { pathsFor, type Paths } from "../../src/paths.js";
import { fakeBrowser, freePort, NO_OS_STORE, WEB } from "../helpers/env.js";
import { FakeServer } from "../helpers/fake.js";
import { repoRoot, SYS_PATH } from "../helpers/paths.js";

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const newPaths = (): Paths => pathsFor(join(mkdtempSync(join(tmpdir(), "owl-onepage-")), "worklog"));
const asked = (p: Paths): string => readFileSync(p.askedFile, "utf8");
const dir = (p: Paths): string => join(p.root, "connecting");
const left = (p: Paths): string[] => (existsSync(dir(p)) ? readdirSync(dir(p)) : []);

async function until(what: string, ok: () => boolean): Promise<void> {
  for (let n = 0; !ok(); n++) {
    if (n > 400) assert.fail(`never happened: ${what}`);
    await pause(25);
  }
}

interface Run {
  opened: string[];
  lines: string[];
  /** The browser answers this run's page. */
  answer(query?: string): void;
  ended: Promise<ConnectResult>;
}

async function start(paths: Paths, o: ConnectOpts = {}): Promise<Run> {
  const server = new FakeServer();
  const ctx = await openCtx({ paths, fetchImpl: server.fetch, info: { env: "prod", apiBase: server.base, webBase: WEB, pluginVersion: "0.2.0" }, ...NO_OS_STORE });
  const port = await freePort();
  const opened: string[] = [];
  const lines: string[] = [];
  const ended = connect(ctx, { line: (s) => void lines.push(s) }, { port, timeoutMs: 8000, openUrl: (u) => void opened.push(u), ...o });
  return { opened, lines, ended, answer: (q = "code=CODE") => fakeBrowser(port, (st) => `${q}&state=${st}`).open(opened[0] as string) };
}

async function waiting(paths: Paths, o: ConnectOpts = {}): Promise<Run> {
  const r = await start(paths, o);
  await until("the first page opened", () => r.opened.length === 1);
  return r;
}

test("a waiting run is reused: no second page, the same attempt, its URL in one line, and the same account", async () => {
  const paths = newPaths();
  const a = await waiting(paths);
  const id = asked(paths);
  const b = await start(paths);
  await until("the second run spoke or opened", () => b.lines.length + b.opened.length > 0);
  assert.deepEqual(b.opened, []);
  assert.equal(asked(paths), id);
  assert.equal(b.lines.length, 1);
  assert.match(b.lines[0]!, /already open in your browser/);
  assert.ok(b.lines[0]!.includes(a.opened[0]!));
  a.answer(); // the checks did not use up the one callback
  assert.equal((await a.ended).ok, true);
  const rb = await b.ended;
  assert.equal(resultLine([rb]), "Connected as me@example.test. Logging is on for Claude Code.");
  assert.equal(b.lines.length, 1);
  assert.deepEqual(left(paths), []);
});

test("the file of a waiting run is user-only, holds only the URL the browser has, and goes when the run ends", async () => {
  const paths = newPaths();
  const a = await waiting(paths);
  assert.equal(left(paths).length, 1);
  const f = join(dir(paths), left(paths)[0]!);
  assert.equal(readFileSync(f, "utf8"), a.opened[0]);
  if (process.platform !== "win32") assert.equal(statSync(f).mode & 0o777, 0o600);
  a.answer();
  assert.equal((await a.ended).ok, true);
  assert.deepEqual(left(paths), []);
});

for (const end of ["cancel", "timeout"] as const) {
  test(`${end}: the run that waited says not connected, the marker stays, and the next connect opens a fresh page`, async () => {
    const paths = newPaths();
    const a = await waiting(paths, end === "timeout" ? { timeoutMs: 1500 } : {});
    const b = await start(paths);
    await until("the second run spoke or opened", () => b.lines.length + b.opened.length > 0);
    if (end === "cancel") a.answer("error=access_denied");
    assert.equal((await a.ended).ok, false);
    const rb = await b.ended;
    assert.deepEqual(b.opened, []);
    assert.equal(rb.ok, false);
    assert.match(rb.why ?? "", /to try again, type \/onepeek-owl:connect/);
    assert.ok(existsSync(paths.askedFile), "the hook never opens again");
    assert.deepEqual(left(paths).filter((n) => !n.endsWith(".ended")), []);
    const c = await waiting(paths);
    assert.notEqual(c.opened[0], a.opened[0]);
    c.answer();
    assert.equal((await c.ended).ok, true);
  });
}

test("two connects starting at once end with one page, and both say connected", async () => {
  for (let n = 0; n < 5; n++) {
    const paths = newPaths();
    await openCtx({ paths, ...NO_OS_STORE }); // the key exists, as after the hook's first start
    const runs = await Promise.all([start(paths), start(paths), start(paths)]);
    const pages = (): number => runs.reduce((s, r) => s + r.opened.length, 0);
    await until("every run opened a page or spoke", () => runs.every((r) => r.opened.length + r.lines.length > 0));
    assert.equal(pages(), 1);
    runs.find((r) => r.opened.length === 1)!.answer();
    for (const r of runs) assert.equal((await r.ended).ok, true);
    assert.equal(pages(), 1);
  }
});

test("a second connect after the click, while the first run still registers, opens no page either", async () => {
  const paths = newPaths();
  const server = new FakeServer();
  let go = (): void => undefined;
  const held = new Promise<void>((r) => (go = r));
  const ctx = await openCtx({ paths, info: { env: "prod", apiBase: server.base, webBase: WEB, pluginVersion: "0.2.0" }, ...NO_OS_STORE, fetchImpl: async (...a: Parameters<typeof server.fetch>) => {
    await held;
    return server.fetch(...a);
  } });
  const port = await freePort();
  let url = "";
  const a = connect(ctx, { line: () => undefined }, { port, timeoutMs: 8000, openUrl: (u) => void (url = u) });
  await until("the first page opened", () => url !== "");
  fakeBrowser(port, (st) => `code=CODE&state=${st}`).open(url);
  await pause(300);
  const b = await start(paths);
  await until("the second run spoke or opened", () => b.lines.length + b.opened.length > 0);
  go();
  assert.equal((await a).ok, true);
  assert.equal((await b.ended).ok, true);
  assert.deepEqual(b.opened, []);
});

test("a killed run is replaced, even when another program took its port", async () => {
  const paths = newPaths();
  const port = await freePort();
  const at = (f: string): string => JSON.stringify(pathToFileURL(join(repoRoot(), "dist", f)).href);
  const home = mkdtempSync(join(tmpdir(), "owl-onepage-home-"));
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { connect } from ${at("src/cli/commands.js")};
    import { openCtx } from ${at("src/cli/ctx.js")};
    import { pathsFor } from ${at("src/paths.js")};
    import { NO_OS_STORE, WEB } from ${at("tests/helpers/env.js")};
    import { FakeServer } from ${at("tests/helpers/fake.js")};
    const s = new FakeServer();
    const ctx = await openCtx({ paths: pathsFor(${JSON.stringify(paths.root)}), fetchImpl: s.fetch, info: { env: "prod", apiBase: s.base, webBase: WEB, pluginVersion: "0.2.0" }, ...NO_OS_STORE });
    await connect(ctx, { line: () => undefined }, { port: ${port}, timeoutMs: 60000, openUrl: () => void process.stdout.write("open") });
  `], { env: { PATH: SYS_PATH, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: home }, stdio: ["ignore", "pipe", "inherit"] });
  let said = "";
  child.stdout.on("data", (b) => (said += String(b)));
  await until("the child opened its page", () => said === "open");
  const joined = await start(paths);
  await until("a live run in another process is reused", () => joined.lines.length + joined.opened.length > 0);
  assert.deepEqual(joined.opened, []);
  const id = asked(paths);
  const gone = new Promise((r) => child.on("close", r));
  child.kill("SIGKILL");
  await gone;
  assert.equal((await joined.ended).ok, false, "the run that waited does not hang");
  const other = createServer((_q, res) => void res.writeHead(404).end());
  await new Promise<void>((r) => other.listen(port, "127.0.0.1", r));
  try {
    assert.equal(left(paths).length, 1, "the killed run left its file");
    const c = await waiting(paths);
    assert.notEqual(asked(paths), id);
    assert.equal(left(paths).length, 1, "the dead run's file is gone");
    c.answer();
    assert.equal((await c.ended).ok, true);
  } finally {
    other.close();
  }
});

if (process.platform !== "win32") test("Ctrl-C removes the file and still ends the run", async () => {
  const paths = newPaths();
  const at = (f: string): string => JSON.stringify(pathToFileURL(join(repoRoot(), "dist", f)).href);
  const home = mkdtempSync(join(tmpdir(), "owl-onepage-home-"));
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import { connect } from ${at("src/cli/commands.js")};
    import { openCtx } from ${at("src/cli/ctx.js")};
    import { pathsFor } from ${at("src/paths.js")};
    import { NO_OS_STORE } from ${at("tests/helpers/env.js")};
    const ctx = await openCtx({ paths: pathsFor(${JSON.stringify(paths.root)}), ...NO_OS_STORE });
    await connect(ctx, { line: () => undefined }, { port: ${await freePort()}, timeoutMs: 60000, openUrl: () => void process.stdout.write("open") });
  `], { env: { PATH: SYS_PATH, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: home }, stdio: ["ignore", "pipe", "inherit"] });
  let said = "";
  child.stdout.on("data", (b) => (said += String(b)));
  await until("the child opened its page", () => said === "open");
  assert.equal(left(paths).length, 1);
  const gone = new Promise<unknown>((r) => child.on("close", (_c, sig) => r(sig)));
  child.kill("SIGINT");
  assert.equal(await gone, "SIGINT");
  assert.deepEqual(left(paths), []);
  assert.ok(existsSync(paths.askedFile));
});

test("a run whose port was taken never counts as waiting", async () => {
  const paths = newPaths();
  const port = await freePort();
  const other = createServer((_q, res) => void res.writeHead(404).end());
  await new Promise<void>((r) => other.listen(port, "127.0.0.1", r));
  try {
    let go = (): void => undefined;
    const slow = new Promise<void>((r) => (go = r));
    const a = await start(paths, { port, openUrl: () => slow }); // its opener is still running
    await until("the first run took the attempt", () => existsSync(paths.askedFile));
    const b = await waiting(paths);
    go();
    assert.equal((await a.ended).ok, false);
    assert.equal(left(paths).length, 1, "run A's end leaves run B's file");
    b.answer();
    assert.equal((await b.ended).ok, true);
  } finally {
    other.close();
  }
});

test("disconnect while waiting: the file goes, the run that waited ends not connected, the old page saves nothing", async () => {
  const paths = newPaths();
  const a = await waiting(paths);
  const b = await start(paths);
  await until("the second run spoke or opened", () => b.lines.length + b.opened.length > 0);
  assert.deepEqual(b.opened, []);
  assert.equal(await uninstall(await openCtx({ paths, ...NO_OS_STORE }), { line: () => undefined }), true);
  assert.deepEqual(readdirSync(paths.root), ["disconnected"]);
  assert.equal((await b.ended).ok, false);
  assert.equal(existsSync(paths.askedFile), false);
  const c = await waiting(paths);
  a.answer();
  assert.equal((await a.ended).ok, false);
  assert.equal(existsSync(paths.vaultFile), false);
  assert.equal(left(paths).length, 1, "the old run's end leaves the new run's file");
  c.answer();
  assert.equal((await c.ended).ok, true);
});

test("--reset still opens its own page and makes the waiting one stale", async () => {
  const paths = newPaths();
  const a = await waiting(paths);
  const id = asked(paths);
  const b = await waiting(paths, { reset: true });
  assert.notEqual(asked(paths), id);
  a.answer();
  assert.equal((await a.ended).ok, false);
  b.answer();
  assert.equal((await b.ended).ok, true);
});
