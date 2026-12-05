// One background run of one daily or past job (LLD section 4e), from its project folder to a sorted ending. Owl gathers
// nothing: the run is the fixed command, and Claude looks at the project and its chats itself, behind the run guard. No file
// is written here: the helper records the ending in the ledger. Every side effect is a port, so each fault can be injected.
import type { Job } from "../jobs/states.js";
import { readAnswer, type RunResult } from "./answer.js";
import { buildInput, macAddresses, type RunTemplates } from "./input.js";
import { chatFolder, RUN_TIMEOUT_MS, runArgs, type Runner } from "./launch.js";

export interface RunPorts {
  runner: Runner;
  /** `claude`'s path, or undefined (F9). */
  claude: () => string | undefined;
  /** The run's clean environment (launch.ts `runEnv`). */
  env: Record<string, string>;
  templates: RunTemplates;
  /** Owl's own copy of the window's hourly items for this project folder (daily only; "already reported"). */
  reported: (projectRoot: string, from: string, to: string) => string[];
  /** The person's GitHub addresses for this project's ask, when known (LLD 4e "Git email"). */
  addresses?: (projectRoot: string) => string[];
  /** This Mac's default author addresses (input.ts `macAddresses`). */
  mac?: () => string[];
  timeoutMs?: number;
  /** Called once `claude` was found, just before the run starts (the caps count it here, R6). */
  beforeRun?: () => Promise<void> | void;
}

export type JobRun = RunResult;

export async function runJob(job: Pick<Job, "kind" | "project_ref" | "window">, projectRoot: string, p: RunPorts): Promise<JobRun> {
  const { from, to } = job.window;
  const bin = p.claude();
  if (!bin) return { kind: "stop", problem: "claude_not_found" };
  const reported = job.kind === "daily" ? p.reported(projectRoot, from, to) : [];
  const addresses = [...(p.mac ?? macAddresses)(), ...(p.addresses?.(projectRoot) ?? [])];
  const template = job.kind === "past" ? p.templates.past : p.templates.daily;
  const input = buildInput(template, { window: job.window, chats: chatFolder(projectRoot, p.env), addresses, reported });
  await p.beforeRun?.();
  const end = await p.runner({ bin, args: runArgs(projectRoot, p.env), cwd: projectRoot, env: p.env }, input, p.timeoutMs ?? RUN_TIMEOUT_MS);
  return readAnswer(end);
}
