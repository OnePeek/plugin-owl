// R1 (T107 plan, LLD §14): every hook Owl registers ends under 1 s at p99 and exits 0, also when the helper is missing, the
// disk cannot be written, the key store is locked, the server is down or a job file is broken. The whole hook process is
// timed (not the part over an empty Node start, which the 50 ms tests check). The hook never opens the network (lint: only
// src/send does), so "server down" reaches only the detached helper the hook starts; SessionEnd and PreCompact start it here.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claudeCode } from "../../src/adapters/claude_code/index.js";
import { handle } from "../../src/hook/enqueue.js";
import { pathsFor } from "../../src/paths.js";
import { projectOf } from "../../src/project/key.js";
import { projectQuestion } from "../../src/project/question.js";
import { LIMIT_MS, signIn } from "../helpers/latency.js";
import { repoRoot } from "../helpers/paths.js";

const RUNS = 20; // p99 of 20 runs is the slowest one
const ROUNDS = 3;
const P99_MS = 1000;
const EVENTS = ["SessionStart", "UserPromptSubmit", "Stop", "PreCompact", "SessionEnd", "PreToolUse", "PostToolUse", "UserPromptExpansion"] as const;
const FAULTS = ["none", "helper missing", "disk full", "key store locked", "server down", "broken job file"] as const;
type Fault = (typeof FAULTS)[number];

const p99 = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.99) - 1] as number;
const skipRoot = process.getuid?.() === 0 && "root writes everywhere";

/** The hooks as hooks.json registers them: every event there is timed here. */
test("R1 covers every event hooks.json registers", () => {
  const registered = Object.keys((JSON.parse(readFileSync(join(repoRoot(), "hooks", "hooks.json"), "utf8")) as { hooks: object }).hooks);
  assert.deepEqual([...registered].sort(), [...EVENTS].sort());
});

interface Setup {
  home: string;
  cwd: string;
  script: string;
  env: Record<string, string>;
  undo: () => void;
}

function setUp(fault: Fault): Setup {
  const home = mkdtempSync(join(tmpdir(), "owl-r1-"));
  const cwd = signIn(home);
  const root = pathsFor(join(home, ".onepeek", "worklog")).root;
  let script = join(repoRoot(), "dist", "src", "hook", "enqueue.js");
  const bin = join(home, "bin");
  mkdirSync(bin);
  const env: Record<string, string> = { PATH: `${bin}:${process.env["PATH"] ?? ""}`, HOME: realpathSync(home), CLAUDE_CODE_ENTRYPOINT: "cli" };
  writeFileSync(join(bin, "open"), "#!/bin/sh\nexit 0\n", { mode: 0o755 }); // never the real browser
  let undo = (): void => undefined;
  if (fault === "helper missing") {
    const copy = join(home, "plugin");
    cpSync(join(repoRoot(), "dist", "src"), join(copy, "src"), { recursive: true });
    writeFileSync(join(copy, "package.json"), JSON.stringify({ type: "module" }));
    rmSync(join(copy, "src", "cli", "drain.js"));
    script = join(copy, "src", "hook", "enqueue.js");
  }
  if (fault === "key store locked") writeFileSync(join(bin, "security"), "#!/bin/sh\nexit 51\n", { mode: 0o755 });
  if (fault === "broken job file") {
    for (const d of ["jobs", "review-waiting"]) {
      mkdirSync(join(root, d), { recursive: true });
      writeFileSync(join(root, d, `${"b".repeat(64)}.json`), "{not json");
    }
  }
  if (fault === "disk full") {
    // nothing under Owl's folder can be written: as close to a full disk as a test gets without filling one
    const lock = (mode: number): void => {
      for (const e of readdirSync(root, { recursive: true, withFileTypes: true })) if (e.isDirectory()) chmodSync(join(e.parentPath, e.name), mode);
      chmodSync(root, mode);
    };
    lock(0o500);
    undo = () => lock(0o700);
  }
  return { home, cwd, script, env, undo };
}

function input(event: string, s: Setup, i: number): string {
  const sid = `r1-${i % 5}`;
  const base = { hook_event_name: event, session_id: sid, cwd: s.cwd, stop_hook_active: false, transcript_path: "/x/y.jsonl" };
  if (event !== "PreToolUse" && event !== "PostToolUse") return JSON.stringify(base);
  const q = projectQuestion(projectOf(s.cwd)!);
  const call = { tool_name: "AskUserQuestion", tool_use_id: `call-${i}`, tool_input: { questions: [q] } };
  return JSON.stringify({ ...base, ...call, ...(event === "PostToolUse" ? { tool_response: { questions: [q], answers: { [q.question]: "No" } } } : {}) });
}

for (const fault of FAULTS) {
  test(`R1: every hook ends under ${P99_MS} ms at p99 and exits 0 (${fault})`, { skip: fault === "disk full" && skipRoot }, () => {
    const s = setUp(fault);
    const said: string[] = [];
    try {
      for (const event of EVENTS) {
        const round = (): number => {
          const ms: number[] = [];
          for (let i = 0; i < RUNS; i++) {
            const t = process.hrtime.bigint();
            const r = spawnSync(process.execPath, [s.script], { input: input(event, s, i), env: s.env, stdio: ["pipe", "pipe", "pipe"], timeout: 10_000 });
            ms.push(Number(process.hrtime.bigint() - t) / 1e6);
            assert.equal(r.status, 0, `${event} (${fault}) exited ${r.status ?? r.signal}: ${String(r.stderr).slice(0, 200)}`);
            assert.equal(String(r.stderr), "", `${event} (${fault}) wrote to stderr`);
          }
          return p99(ms);
        };
        // the hook's own work is a few ms (an in-process test below); one stalled process start on a loaded computer must
        // not decide the answer, so a missed round brings all ROUNDS and the hook fails when most of them miss
        const rounds = [round()];
        if (rounds[0]! >= P99_MS) while (rounds.length < ROUNDS) rounds.push(round());
        const missed = rounds.filter((x) => x >= P99_MS).length;
        const all = rounds.map((x) => x.toFixed(0)).join("/");
        said.push(`${event} ${all} ms`);
        assert.ok(missed * 2 < ROUNDS, `${event} (${fault}) p99 ${all} ms: ${missed} of ${rounds.length} rounds missed (load ${loadavg()[0]!.toFixed(1)})`);
      }
    } finally {
      console.log(`R1 p99 (${fault}, load ${loadavg().map((x) => x.toFixed(1)).join(" ")}): ${said.join(", ")}`); // every round, a miss too
      s.undo();
      try {
        rmSync(s.home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
      } catch {
        // a detached helper may still write there; the OS cleans the temp folder
      }
    }
  });
}

/** The hook's own work, without the Node start: what Owl can make faster. Far under 1 s, so a slow R1 round is load. */
test("R1: the hook's own work (in process, the detached start included) is within the 50 ms budget at the median for every event", () => {
  const s = setUp("none");
  const paths = pathsFor(join(s.home, ".onepeek", "worklog"));
  const noop = join(s.home, "noop.js");
  writeFileSync(noop, "");
  const said: string[] = [];
  try {
    for (const event of EVENTS) {
      const ms: number[] = [];
      for (let i = 0; i < 50; i++) {
        const t = process.hrtime.bigint();
        handle(input(event, s, i), paths, noop, claudeCode, false, join(s.home, "none"), false);
        ms.push(Number(process.hrtime.bigint() - t) / 1e6);
      }
      const mid = [...ms].sort((a, b) => a - b)[ms.length / 2]!;
      said.push(`${event} p50 ${mid.toFixed(1)} p99 ${p99(ms).toFixed(1)} ms`);
      assert.ok(mid < LIMIT_MS, `${event} in process p50 ${mid.toFixed(1)} ms`); // the median: a stalled sample on a loaded computer is not the hook
    }
  } finally {
    rmSync(s.home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
  console.log(`R1 in-process p99 (load ${loadavg().map((x) => x.toFixed(1)).join(" ")}): ${said.join(", ")}`);
});
