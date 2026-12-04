// The background run's input (LLD section 4c): Owl's git list of the window and, for daily, Owl's own copy of those days'
// hourly items given as "already reported". Capped at 20 kB (UTF-8) without cutting a line: the oldest commits go first,
// then the oldest reported items. No commit and nothing reported: no input, so no run (outcome `empty`).
import { HELPER } from "../config.js";
import type { GitCommit } from "../git/log.js";
import type { JobWindow } from "../jobs/id.js";

/** The run's instruction text, with {{PERIOD}}, {{COMMITS}} and {{REPORTED}} (one line per entry, or "none"). */
export type RunTemplate = string;

export interface RunData {
  window: JobWindow;
  commits: GitCommit[];
  reported: string[];
}

const oneLine = (s: string): string => s.replace(/[\r\n\t\x1f]+/g, " ").trim();
const commitLine = (c: GitCommit): string => `- ${c.date.slice(0, 10)}: ${oneLine(c.title)} (${c.files} files changed)`;
const fill = (t: RunTemplate, period: string, commits: string[], reported: string[]): string =>
  t
    .replaceAll("{{PERIOD}}", period)
    .replaceAll("{{COMMITS}}", commits.length ? commits.join("\n") : "none")
    .replaceAll("{{REPORTED}}", reported.length ? reported.join("\n") : "none");

/** The stdin of the run, or undefined when there is nothing to report on. */
export function buildInput(template: RunTemplate, d: RunData, capBytes: number = HELPER.inputCapBytes): string | undefined {
  if (d.commits.length === 0 && d.reported.length === 0) return undefined;
  const period = `${d.window.from} to ${d.window.to} (UTC)`;
  const commits = [...d.commits].sort((a, b) => a.date.localeCompare(b.date)).map(commitLine);
  const reported = d.reported.map((r) => `- ${oneLine(r)}`);
  const size = (): number => Buffer.byteLength(fill(template, period, commits, reported), "utf8");
  while (size() > capBytes && (commits.length > 0 || reported.length > 0)) (commits.length > 0 ? commits : reported).shift();
  return commits.length === 0 && reported.length === 0 ? undefined : fill(template, period, commits, reported);
}
