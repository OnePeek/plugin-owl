// The hidden background run of a daily or past job (LLD section 4c, review M1). One fixed argument list, a clean environment
// plus ONEPEEK_WORKLOG_INTERNAL=1 (Owl's hooks exit at once in it, F6), the prompt on stdin, killed after 10 minutes (F5).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { DRAIN_ENV, pickEnv, RUN_KEY_ENV } from "../state/env.js";
import { INSIGHTS_SCHEMA } from "./schema.js";

export const RUN_TIMEOUT_MS = 10 * 60_000;
export const API_KEY_BUDGET_USD = "0.05";

/** Exactly the LLD's command; `--max-budget-usd 0.05` only when an API key pays for the run. */
export function claudeArgs(apiKey: boolean): string[] {
  return ["-p", "--restricted", "--tools", "Read,Grep,Glob", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--model", "haiku", "--json-schema", JSON.stringify(INSIGHTS_SCHEMA), "--output-format", "json", ...(apiKey ? ["--max-budget-usd", API_KEY_BUDGET_USD] : [])];
}

/** The run's environment: only what it needs, the person's API key when set (decision 688), plus the internal flag. */
export function runEnv(src?: NodeJS.ProcessEnv): Record<string, string> {
  const pick = (names: readonly string[]): Record<string, string> => (src ? pickEnv(names, src) : pickEnv(names));
  const key = pick(RUN_KEY_ENV);
  return { ...pick(DRAIN_ENV), ...(key["ANTHROPIC_API_KEY"] ? key : {}), ONEPEEK_WORKLOG_INTERNAL: "1" };
}

/** An API key pays for the run: then `--max-budget-usd` is passed. */
export const usesApiKey = (env: Record<string, string>): boolean => Boolean(env["ANTHROPIC_API_KEY"]);

/** `claude` in the known install folders, then on PATH (F9: undefined = not found). */
export function findClaude(env: Record<string, string> = runEnv(), home: string = homedir(), exists: (p: string) => boolean = existsSync): string | undefined {
  const known = [join(home, ".claude", "local", "claude"), join(home, ".local", "bin", "claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"];
  const onPath = (env["PATH"] ?? "").split(delimiter).filter(Boolean).map((d) => join(d, "claude"));
  return [...known, ...onPath].find((p) => exists(p));
}

export type RunEnd =
  | { kind: "answer"; stdout: string }
  | { kind: "timeout" }
  | { kind: "crash"; code: number | null; stderr: string; stdout: string };

export interface Spawned {
  bin: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}
export type Runner = (s: Spawned, input: string, timeoutMs: number) => Promise<RunEnd>;

export const realRunner: Runner = (s, input, timeoutMs) =>
  new Promise((resolve) => {
    let out = "";
    let err = "";
    let done = false;
    const child = spawn(s.bin, s.args, { cwd: s.cwd, env: s.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const end = (r: RunEnd): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      end({ kind: "timeout" });
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => void (out.length < 1 << 20 && (out += d.toString("utf8"))));
    child.stderr.on("data", (d: Buffer) => void (err.length < 1 << 16 && (err += d.toString("utf8"))));
    child.on("error", () => end({ kind: "crash", code: null, stderr: err, stdout: out }));
    child.on("close", (code) => end(code === 0 ? { kind: "answer", stdout: out } : { kind: "crash", code, stderr: err, stdout: out }));
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
