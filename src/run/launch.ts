// The hidden background run of a daily or past job (LLD section 4e). One fixed argument list run in the project root, a clean
// environment plus ONEPEEK_WORKLOG_INTERNAL=1 (Owl's hooks exit at once in it, F6), the fixed command on stdin, killed after
// 10 minutes (F5). Read, Grep, Glob and four read-only git forms, every call checked by Owl's run guard (guard.ts), which is
// loaded only through `--settings`.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DRAIN_ENV, pickEnv, RUN_KEY_ENV } from "../state/env.js";
import { INSIGHTS_SCHEMA } from "./schema.js";

export const RUN_TIMEOUT_MS = 10 * 60_000;
export const API_KEY_BUDGET_USD = "0.05";

/** The tools Claude Code pre-allows in the run: Claude Code's own prefix rules; the run guard is the control (LLD 4e). */
export const ALLOWED_TOOLS = ["Read", "Grep", "Glob", "Bash(git log:*)", "Bash(git show:*)", "Bash(git diff:*)", "Bash(git blame:*)"] as const;
/** The run guard's own budget is 1 s; the hook timeout is longer, so a slow start never lets a call through unchecked. */
export const GUARD_TIMEOUT_S = 10;

/** The built run guard script. */
export const guardScript = (): string => fileURLToPath(new URL("./guard.js", import.meta.url));

const shq = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Claude Code keeps a project's chats under `<config dir>/projects/<the project path with every non-alphanumeric
 * character as "-">/`; `<config dir>` is CLAUDE_CONFIG_DIR when set, else `~/.claude` (LLD 4e).
 */
export function chatFolder(root: string, env: Record<string, string>, home: string = env["HOME"] ?? homedir()): string {
  const dir = env["CLAUDE_CONFIG_DIR"] || join(home, ".claude");
  return join(dir, "projects", root.replace(/[^A-Za-z0-9]/g, "-"));
}

/** Owl's run settings: only the run guard PreToolUse hook (matcher Bash|Read|Grep|Glob), given its two folders. */
export function runSettings(root: string, chats: string, node: string = process.execPath, guard: string = guardScript()): string {
  const command = [node, guard, root, chats].map(shq).join(" ");
  return JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash|Read|Grep|Glob", hooks: [{ type: "command", command, timeout: GUARD_TIMEOUT_S }] }] } });
}

/** Exactly the LLD's command (section 4e); `--max-budget-usd 0.05` only when an API key pays for the run. */
export function claudeArgs(apiKey: boolean, settings: string): string[] {
  return ["-p", "--tools", "Read,Grep,Glob,Bash", "--allowedTools", ...ALLOWED_TOOLS, "--settings", settings, "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--model", "haiku", "--json-schema", JSON.stringify(INSIGHTS_SCHEMA), "--output-format", "json", ...(apiKey ? ["--max-budget-usd", API_KEY_BUDGET_USD] : [])];
}

/** The whole argument list of one run in `root` with environment `env` (its chat folder and the run guard's settings). */
export const runArgs = (root: string, env: Record<string, string>): string[] => claudeArgs(usesApiKey(env), runSettings(root, chatFolder(root, env)));

/**
 * The run's environment: only what it needs, the person's API key when set (decision 688), the internal flag, and git's
 * (LLD 4e): no pager, no system config. SHELL is fixed to /bin/sh, so the shell that runs the guard's rewritten git command is
 * known (never the person's zsh with its `=cmd` expansion). GIT_EXTERNAL_DIFF, GIT_CONFIG_PARAMETERS and GIT_DIR are never passed through.
 */
export function runEnv(src?: NodeJS.ProcessEnv): Record<string, string> {
  const pick = (names: readonly string[]): Record<string, string> => (src ? pickEnv(names, src) : pickEnv(names));
  const key = pick(RUN_KEY_ENV);
  return { ...pick(DRAIN_ENV), ...(key["ANTHROPIC_API_KEY"] ? key : {}), SHELL: "/bin/sh", GIT_PAGER: "cat", GIT_CONFIG_NOSYSTEM: "1", ONEPEEK_WORKLOG_INTERNAL: "1" };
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
