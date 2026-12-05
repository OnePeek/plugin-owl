// Owl's one git read here (LLD section 4e): the local `remote get-url origin` for the project ref (decision 679); it never
// leaves the laptop. Owl runs no git command about history: no log, no commit, no user.email. The command is an argument
// list, never a shell line. A folder that is gone or not git gives no origin.
import { execFile } from "node:child_process";
import { pickEnv } from "../state/env.js";

/** Runs one git argument list; resolves with stdout, or undefined on any failure. Injectable so tests assert argv exactly. */
export type GitExec = (args: readonly string[]) => Promise<string | undefined>;

const GIT_ENV = ["PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "LANG", "LC_ALL"] as const;

export const realGit: GitExec = (args) =>
  new Promise((resolve) => {
    const env = { ...pickEnv(GIT_ENV), GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
    execFile("git", [...args], { env, timeout: 10_000, maxBuffer: 1 << 20, windowsHide: true }, (err, out) => resolve(err ? undefined : String(out)));
  });

export const originArgs = (project: string): string[] => ["-C", project, "remote", "get-url", "origin"];

/** The origin URL, or undefined (no origin, not git, folder gone). Local only. */
export async function originUrl(git: GitExec, project: string): Promise<string | undefined> {
  const u = (await git(originArgs(project)))?.trim();
  return u ? u : undefined;
}
