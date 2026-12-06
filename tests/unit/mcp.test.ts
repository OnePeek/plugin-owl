import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { MAX_LINE, serve } from "../../src/mcp/server.js";
import { repoRoot } from "../helpers/paths.js";

type Msg = { jsonrpc: string; id?: unknown; result?: Record<string, never>; error?: { code: number; message: string } };
const MAIN = join(repoRoot(), "dist/src/mcp/main.js");

/** Sends raw bytes in, closes, and gives back every answer. */
async function talk(chunks: (string | Buffer)[], call = async (_a: unknown) => ({ text: "Saved.", isError: false })): Promise<Msg[]> {
  const inn = new PassThrough();
  const out = new PassThrough();
  const got: Buffer[] = [];
  out.on("data", (b: Buffer) => got.push(b));
  const done = serve(inn, out, call);
  for (const c of chunks) inn.write(c);
  inn.end();
  await done;
  return Buffer.concat(got).toString().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Msg);
}
const line = (o: unknown) => JSON.stringify(o) + "\n";
const req = (id: unknown, method: string, params?: unknown) => line({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });

test("the handshake, ping and one tool", async () => {
  const r = await talk([req(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } }), line({ jsonrpc: "2.0", method: "notifications/initialized" }), req("p", "ping"), req(2, "tools/list"), req(3, "tools/call", { name: "save_insight", arguments: { a: 1 } }), req(4, "initialize", { protocolVersion: "1999-01-01" })]);
  assert.deepEqual(r.map((m) => m.id), [1, "p", 2, 3, 4], "a notification gets no answer");
  assert.equal(r[0]!.result!["protocolVersion"], "2025-06-18");
  assert.deepEqual(Object.keys(r[0]!.result!["capabilities"]!), ["tools"]);
  assert.deepEqual(r[1]!.result, {});
  const tools = r[2]!.result!["tools"] as unknown as { name: string; inputSchema: { additionalProperties: boolean; properties: object } }[];
  assert.deepEqual(tools.map((t) => t.name), ["save_insight"]);
  assert.equal(tools[0]!.inputSchema.additionalProperties, false);
  assert.deepEqual(Object.keys(tools[0]!.inputSchema.properties), ["token", "items", "skills", "commit_ids", "private_names"]);
  assert.deepEqual(r[3]!.result, { content: [{ type: "text", text: "Saved." }], isError: false });
  assert.notEqual(r[4]!.result!["protocolVersion"], "1999-01-01");
});

test("malformed input gets an error, no crash, and no echo of the text", async () => {
  const bad = ["canaryword\n", "[]\n", "null\n", "7\n", "{}\n", line([{ jsonrpc: "2.0", id: 1, method: "ping" }]), line({ jsonrpc: "1.0", id: 1, method: "ping" }), req({ a: 1 }, "ping"), req(null, "ping"), req("x".repeat(500), "ping"), req(1, "canaryword"), req(1, "tools/call"), req(1, "tools/call", { name: "canaryword" }), req(1, "tools/call", { name: "save_insight", arguments: [] }), "[".repeat(100_000) + "\n", Buffer.from([0xff, 0xfe, 0x7b, 0x0a]), line({ jsonrpc: "2.0", id: 1, method: 5 })];
  for (const b of bad) {
    const r = await talk(["\n", "\r\n", b, req(99, "ping")]);
    assert.equal(r.length, 2, b.toString().slice(0, 60));
    assert.ok(r[0]!.error, b.toString().slice(0, 60));
    assert.deepEqual(r[1], { jsonrpc: "2.0", id: 99, result: {} });
    assert.ok(!JSON.stringify(r[0]).includes("canaryword"));
  }
  assert.deepEqual(await talk([line({ jsonrpc: "2.0", id: 5, result: {} }), line({ jsonrpc: "2.0", method: "canaryword" })]), [], "answers and unknown notices are ignored");
});

test("huge input is dropped while it arrives, and the next call works", async () => {
  const part = Buffer.alloc(64 * 1024, 120);
  const r = await talk([...Array<Buffer>(64).fill(part), "\n", req(1, "ping"), "x".repeat(MAX_LINE + 1)]);
  assert.deepEqual(r.map((m) => m.error?.code ?? m.id), [-32600, 1, -32600]);
});

test("a call split over many chunks, a letter cut in half, and a last line with no end", async () => {
  const seen: unknown[] = [];
  const b = Buffer.from(req(1, "tools/call", { name: "save_insight", arguments: { t: "é" } }) + req(2, "ping").trim());
  const r = await talk([...b].map((x) => Buffer.from([x])), async (a) => (seen.push(a), { text: "ok", isError: false }));
  assert.deepEqual(r.map((m) => m.id), [1, 2]);
  assert.deepEqual(seen, [{ t: "é" }]);
});

test("a tool that throws gives a fixed error with none of its text", async () => {
  const r = await talk([req(1, "tools/call", { name: "save_insight", arguments: {} }), req(2, "ping")], async () => { throw new Error("canaryword"); });
  assert.equal((r[0]!.result as { isError?: boolean }).isError, true);
  assert.ok(!JSON.stringify(r).includes("canaryword"));
  assert.equal(r[1]!.id, 2);
});

test("calls run one at a time", async () => {
  let open = 0;
  let most = 0;
  await talk([1, 2, 3].map((i) => req(i, "tools/call", { name: "save_insight", arguments: {} })), async () => {
    most = Math.max(most, ++open);
    await new Promise((f) => setTimeout(f, 5));
    open--;
    return { text: "ok", isError: false };
  });
  assert.equal(most, 1);
});

test("the shipped program answers over stdio in an empty home, saves nothing with no sign-in, and leaves no file", () => {
  const home = mkdtempSync(join(tmpdir(), "owl-mcp-"));
  const r = spawnSync(process.execPath, [MAIN], { input: req(1, "initialize", {}) + req(2, "tools/call", { name: "save_insight", arguments: { token: "t".repeat(43), items: [] } }), env: { PATH: process.env["PATH"] ?? "", HOME: home, CLAUDE_CONFIG_DIR: join(home, "c") }, encoding: "utf8", timeout: 20_000 });
  const out = r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Msg);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, "");
  assert.equal((out[1]!.result as { isError?: boolean }).isError, true);
  assert.deepEqual(readdirSync(home), []);
});

test("the program ends when the tool stops reading its answers", async () => {
  const home = mkdtempSync(join(tmpdir(), "owl-mcp-"));
  const p = spawn(process.execPath, [MAIN], { env: { PATH: process.env["PATH"] ?? "", HOME: home }, stdio: ["pipe", "pipe", "ignore"] });
  p.stdin.on("error", () => {});
  p.stdout.destroy();
  const code = new Promise<number | null>((f) => p.on("exit", f));
  const t = setInterval(() => p.stdin.write(req(1, "ping")), 20);
  try {
    assert.equal(await code, 0);
  } finally {
    clearInterval(t);
    p.kill();
  }
});

test(".mcp.json starts the built program and nothing else", () => {
  const j = JSON.parse(readFileSync(join(repoRoot(), ".mcp.json"), "utf8")) as unknown;
  assert.deepEqual(j, { mcpServers: { owl: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/dist/src/mcp/main.js"], env: { CLAUDE_PROJECT_DIR: "${CLAUDE_PROJECT_DIR}" } } } }); // D3: owl_status knows this project
  assert.ok(existsSync(MAIN));
});

/** Every built file the program can load. */
function reach(file: string, seen = new Map<string, string>()): Map<string, string> {
  if (seen.has(file)) return seen;
  const src = readFileSync(file, "utf8");
  seen.set(file, src);
  for (const m of src.matchAll(/(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g)) reach(join(dirname(file), m[1]!), seen);
  return seen;
}
const reached = () => [...reach(MAIN)].map(([f, s]) => [f.slice(repoRoot().length), s] as const);

test("test_only_send_uses_network: nothing the save tool can load reaches the network, the signer or the sender", () => {
  const all = reached();
  assert.ok(all.some(([f]) => f.endsWith("insight/save.js")));
  for (const [f, s] of all) {
    assert.ok(!/src\/(?:send|sign|spool|auth|record)\//.test(f), f);
    assert.ok(!/(?:from|import|require)\s*\(?\s*["'](?:node:)?(?:http|https|http2|net|tls|dns|dgram|inspector|undici)(?:\/[a-z]+)?["']|\bfetch\s*\(|WebSocket|process\.binding/.test(s), f);
  }
  assert.equal(spawnSync(process.execPath, [join(repoRoot(), "scripts/lint.mjs")], { encoding: "utf8" }).status, 0);
});

test("test_owl_reads_no_chat_or_commits: no transcript, no git, and the program runs when it may read only its own code", () => {
  for (const [f, s] of reached()) {
    // the one git call of LLD 4a finds the project folder; any other use still fails
    const one = f.endsWith("project/key.js") ? s.replace('execFileSync("git", ["rev-parse", "--git-common-dir"], {', "").replace('? "folder" : "git" }', "") : s;
    // the command words (src/words) name the verb "projects" (/onepeek-owl:projects) and open no file
    if (/src\/words\//.test(f)) assert.ok(!/node:fs|readFile|readdir/.test(s), f);
    const words = /src\/words\//.test(f) ? one.replace(/["'`]projects["'`]/g, "") : one;
    const code = words.replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, "");
    assert.ok(!/transcript|["'`](?:projects|git)["'`]|\bgit\s+(?:log|show|diff|rev-)/.test(code), f);
  }
  const home = mkdtempSync(join(tmpdir(), "owl-mcp-"));
  const chat = join(home, "c", "projects", "p");
  mkdirSync(chat, { recursive: true });
  writeFileSync(join(chat, "s.jsonl"), "canaryword");
  const r = spawnSync(process.execPath, ["--permission", `--allow-fs-read=${repoRoot()}*`, `--allow-fs-read=${join(home, ".onepeek")}*`, MAIN], { input: req(1, "tools/list") + req(2, "tools/call", { name: "save_insight", arguments: { token: "t".repeat(43), items: [] } }), env: { PATH: process.env["PATH"] ?? "", HOME: home, CLAUDE_CONFIG_DIR: join(home, "c") }, encoding: "utf8", timeout: 20_000 });
  assert.equal(r.status, 0, r.stderr.slice(0, 400));
  assert.equal(r.stdout.split("\n").filter(Boolean).length, 2);
  assert.ok(!r.stdout.includes("canaryword"));
});
