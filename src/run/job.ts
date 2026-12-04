// One background run of one daily or past job (LLD section 4c), from its project folder to a sorted ending. No file is
// written here: the helper records the ending in the ledger. Every side effect is a port, so each fault can be injected.
import { ownCommits, type GitExec } from "../git/log.js";
import type { Job } from "../jobs/states.js";
import { readAnswer, type RunResult } from "./answer.js";
import { buildInput, type RunTemplate } from "./input.js";
import { claudeArgs, RUN_TIMEOUT_MS, usesApiKey, type Runner } from "./launch.js";

export interface RunPorts {
  git: GitExec;
  runner: Runner;
  /** `claude`'s path, or undefined (F9). */
  claude: () => string | undefined;
  /** The run's clean environment (launch.ts `runEnv`). */
  env: Record<string, string>;
  template: RunTemplate;
  /** Owl's own copy of the window's hourly items for this project folder (daily only; "already reported"). */
  reported: (projectRoot: string, from: string, to: string) => string[];
  timeoutMs?: number;
  /** Called once input exists and `claude` was found, just before the run starts (the caps count it here, R6). */
  beforeRun?: () => Promise<void> | void;
  /** Is the project folder there (a gone folder has nothing to wait for)? Default: the file system. */
  exists?: (path: string) => boolean;
}

/** `empty`: no input, so no run was started (and none is counted). */
export type JobRun = RunResult | { kind: "empty" };

export async function runJob(job: Pick<Job, "kind" | "project_ref" | "window">, projectRoot: string, p: RunPorts): Promise<JobRun> {
  const { from, to } = job.window;
  const commits = await ownCommits(p.git, projectRoot, from, to, p.exists);
  if (!Array.isArray(commits)) return { kind: "wait", reason: "no_git_email" }; // never filled from other authors, never empty
  const reported = job.kind === "daily" ? p.reported(projectRoot, from, to) : [];
  const input = buildInput(p.template, { window: job.window, commits, reported });
  if (input === undefined) return { kind: "empty" };
  const bin = p.claude();
  if (!bin) return { kind: "stop", problem: "claude_not_found" };
  await p.beforeRun?.();
  const end = await p.runner({ bin, args: claudeArgs(usesApiKey(p.env)), cwd: projectRoot, env: p.env }, input, p.timeoutMs ?? RUN_TIMEOUT_MS);
  return readAnswer(end);
}
