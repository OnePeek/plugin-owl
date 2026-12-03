// The privacy suite (merge gate, LLD §15): only the schema's fields leave the device, and no planted text is ever on the wire.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { adapterFor } from "../../src/adapters/index.js";
import { drain, send } from "../../src/cli/engine.js";
import { handle } from "../../src/hook/enqueue.js";
import { buildGap } from "../../src/record/build.js";
import { finalizeInsight } from "../../src/record/insight.js";
import { validateRecord } from "../../src/record/schema.js";
import { canaries } from "../helpers/canary.js";
import { makeEnv } from "../helpers/env.js";
import { repoRoot } from "../helpers/paths.js";

const MIN = 60_000;

test("test_privacy_fixtures_canaries_never_on_wire: a hostile session (prompt, log, hook fields) puts nothing on the wire or on disk", async () => {
  for (let round = 0; round < 3; round++) {
    const env = await makeEnv();
    const planted = Object.values(canaries).map((make) => make());
    const log = join(env.ctx.toolHome, "projects", "p", "s-1.jsonl");
    writeFileSync(log, JSON.stringify({ type: "user", message: { content: planted.join(" ") } }) + "\n");
    for (const e of ["SessionStart", "UserPromptSubmit", "Stop", "PreCompact", "SessionEnd"]) handle(JSON.stringify({ hook_event_name: e, session_id: "s-1", cwd: "/work/shop", transcript_path: log, prompt: planted.join(" "), user_email: planted[0] }), env.ctx.paths, "/nowhere/drain.js", adapterFor("claude_code"), false);
    const seen = env.server.seen.length;
    await drain(env.ctx, async (ms) => void (env.clock.now += ms));
    assert.equal(env.server.seen.length, seen, "nothing to send: no request");
    const disk = readdirSync(env.ctx.paths.root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => readFileSync(join(e.parentPath, e.name), "utf8")).join("\n");
    for (const v of planted) assert.ok(!env.server.allBodies.includes(v) && !disk.includes(v));
  }
});

test("each secret shape in a text is refused by the device filter", () => {
  for (const kind of ["awsKey", "githubToken", "slackToken", "stripeKey", "openaiKey", "googleKey", "jwt", "privateKeyHeader", "dbUrl", "hex40", "base64Blob", "email", "url", "path", "ip", "envLine"] as const) {
    const r = finalizeInsight(JSON.stringify({ summary: `Fixed a settings problem in the service where ${canaries[kind]()} was wrong.`, task_type: "bugfix", decisions: [], skills: [] }), { learned: [], blocklist: [] });
    assert.equal(r.ok, false, kind);
  }
});

test("test_only_insight_carries_session_text: every string outside insight is a closed-shape value", async () => {
  const env = await makeEnv();
  await env.add("h");
  env.clock.now += 11 * MIN;
  await send(env.ctx);
  const rec = env.server.accepted[0]!.record;
  assert.deepEqual(validateRecord(rec), []);
  const shapes: RegExp[] = [/^[0-9a-f]{64}$/, /^[0-9a-f-]{36}$/, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/, /^(session|local|preprod|prod|software|hardware|claude_code|onepeek-ai-plugin|worklog_record\.v2)$/, /^[0-9][0-9A-Za-z.+-]{0,31}$/];
  const walk = (v: unknown, path: string): void => {
    if (path.startsWith("insight")) return;
    if (typeof v === "string") assert.ok(shapes.some((s) => s.test(v)), `${path} = ${v.slice(0, 20)}`);
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}.${i}`));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
  };
  walk(rec, "");
});

test("test_record_schema_has_no_scoring_fields", () => {
  const src = readFileSync(join(repoRoot(), "src", "record", "schema.ts"), "utf8");
  assert.ok(!/score|level|pattern_id|github_link|confirm/i.test(src.replace(/\bpattern\b/g, "")));
  const rec = buildGap({ tool: "claude_code", env: "prod", install_id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", seq: 1, prev_hash: "0".repeat(64), created_at_device: "2026-11-20T10:00:00.000Z", key_store: "software", plugin_version: "0.2.0", plugin_build_sha256: "a".repeat(64), prompt_sha256: "b".repeat(64), tool_version: "1" }, "discarded");
  assert.ok(!Object.keys(rec).some((k) => /score|level|rank/.test(k)));
});

test("no source file opens a session log, and the one git call finds the project folder", () => {
  const src = join(repoRoot(), "src");
  for (const f of readdirSync(src, { recursive: true, encoding: "utf8" }).filter((n) => n.endsWith(".ts"))) assert.doesNotMatch(readFileSync(join(src, f), "utf8"), /transcript_path|\.claude\/projects|"projects"/, f);
  // the one git call finds the project folder (LLD 4a); it reads no commits
  const git = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((n) => n.endsWith(".ts")).flatMap((f) => [...readFileSync(join(src, f), "utf8").matchAll(/["']git["'](?:, \[[^\]]*\])?/g)].map((m) => `${f.replaceAll("\\", "/")} ${m[0]}`));
  assert.deepEqual(git.filter((g) => !/ "git"$/.test(g)), ['project/key.ts "git", ["rev-parse", "--git-common-dir"]']);
  assert.deepEqual(git.filter((g) => / "git"$/.test(g) && !g.startsWith("project/")), []);
});
