// What /onepeek-owl:status says about Owl's reports (R2, LLD 4c): the jobs that are due, the ones that gave up and why, and the
// ones the server refused ("not sent: <reason>"). It reads only the plain, content-free ledger files under `jobs/` (one per
// job, written by the helper); a file it cannot read is skipped. Nothing here opens a key or the network.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The fields of a ledger job this report reads (the helper's `Job`, src/jobs/states.ts). */
export interface JobView {
  /** The ledger file's name: the job id. */
  id?: string;
  kind: "hourly" | "daily" | "past";
  project_ref: string;
  window: { from: string; to: string };
  state: "due" | "running" | "written" | "queued" | "acked" | "gave_up" | "dropped";
  next_try?: string;
  last_error?: string;
  reason?: string;
  /** LLD 4d: a due job that waits (only `no_git_email`). */
  wait?: "no_git_email";
}

const OPEN = new Set(["due", "running", "written", "queued"]);
const KINDS = new Set(["hourly", "daily", "past"]);
const STATES = new Set([...OPEN, "acked", "gave_up", "dropped"]);
const CODE = /^[a-z0-9_]{1,64}$/;

function viewOf(v: unknown, id?: string): JobView | undefined {
  if (!v || typeof v !== "object") return undefined;
  const j = v as Record<string, unknown>;
  const w = j["window"] as Record<string, unknown> | undefined;
  if (!KINDS.has(j["kind"] as string) || !STATES.has(j["state"] as string) || typeof j["project_ref"] !== "string") return undefined;
  if (typeof w?.["from"] !== "string" || typeof w["to"] !== "string") return undefined;
  const code = (k: string): string | undefined => (typeof j[k] === "string" && CODE.test(j[k] as string) ? (j[k] as string) : undefined); // a code, never text
  return {
    ...(id ? { id } : {}),
    kind: j["kind"] as JobView["kind"],
    project_ref: j["project_ref"],
    window: { from: w["from"].slice(0, 10), to: w["to"].slice(0, 10) },
    state: j["state"] as JobView["state"],
    ...(typeof j["next_try"] === "string" ? { next_try: j["next_try"] } : {}),
    ...(code("last_error") ? { last_error: code("last_error")! } : {}),
    ...(code("reason") ? { reason: code("reason")! } : {}),
    ...(j["state"] === "due" && j["wait"] === "no_git_email" ? { wait: "no_git_email" as const } : {}),
  };
}

/** Every readable job of the ledger in `<root>/jobs`. */
export function readJobs(root: string): JobView[] {
  const dir = join(root, "jobs");
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    if (!/^[0-9a-f]{64}\.json$/.test(n)) return [];
    try {
      return viewOf(JSON.parse(readFileSync(join(dir, n), "utf8")), n.slice(0, 64)) ?? [];
    } catch {
      return [];
    }
  });
}

/** Plain words for a gave-up reason (GaveUpReason). */
const GAVE_UP_WORDS: Record<string, string> = {
  attempts_exhausted: "tried 3 times without an answer",
  update_needed: "Claude Code needs an update",
  server_refused: "OnePeek refused it",
};

/** Plain words for a job's wait (LLD 4d; the same words as owl_status). */
export const WAIT_WORDS: Record<NonNullable<JobView["wait"]>, string> = {
  no_git_email: "git has no user.email in this project",
};

/** The project refs whose daily or past job waits for a git user.email (owl_status, /onepeek-owl:status). */
export const noEmailRefs = (jobs: JobView[]): Set<string> => new Set(jobs.filter((j) => j.wait === "no_git_email").map((j) => j.project_ref));

const what = (j: JobView, label: (ref: string) => string): string => {
  const span = j.kind === "hourly" ? j.window.from : j.window.from === j.window.to ? j.window.from : `${j.window.from} to ${j.window.to}`;
  return `${j.kind} report for ${label(j.project_ref)} (${span})`;
};

/** Held: a written job whose flagged items wait for the person's review (jobs/waiting.ts heldForReview). */
export type Held = (jobId: string) => boolean;
const NONE_HELD: Held = () => false;

/** Written and held for review: its items wait for the person, not for a send. */
export const waitsForReview = (j: JobView, held: Held): boolean => j.state === "written" && j.id !== undefined && held(j.id);

/** A due job in plain words: not written yet, written and waiting for the person's review, or waiting to send. */
const dueWords = (j: JobView, held: Held): string => (waitsForReview(j, held) ? "waiting for your review" : j.state === "written" || j.state === "queued" ? "waiting to send" : "not written yet");

/** The status lines about reports, newest windows first; at most `max` lines of each kind. */
export function reportLines(jobs: JobView[], label: (ref: string) => string, max = 10, held: Held = NONE_HELD): string[] {
  const sorted = [...jobs].sort((a, b) => b.window.from.localeCompare(a.window.from));
  const due = sorted.filter((j) => OPEN.has(j.state));
  const notSent = sorted.filter((j) => j.state === "gave_up" && j.reason === "server_refused");
  const gaveUp = sorted.filter((j) => j.state === "gave_up" && j.reason !== "server_refused");
  const out: string[] = [];
  if (due.length > 0) {
    out.push(`Reports due: ${due.length}.`);
    for (const j of due.slice(0, max)) out.push(`  ${what(j, label)}: ${j.wait ? `waiting: ${WAIT_WORDS[j.wait]}` : dueWords(j, held)}${!j.wait && j.last_error ? ` (last try: ${j.last_error})` : ""}.`);
  }
  if (gaveUp.length > 0) {
    out.push(`Reports Owl gave up on: ${gaveUp.length}.`);
    for (const j of gaveUp.slice(0, max)) out.push(`  ${what(j, label)}: gave up: ${GAVE_UP_WORDS[j.reason ?? ""] ?? j.reason ?? "unknown reason"}.`);
  }
  if (notSent.length > 0) {
    out.push(`Reports not sent: ${notSent.length}.`);
    for (const j of notSent.slice(0, max)) out.push(`  ${what(j, label)}: not sent: ${j.last_error ?? "refused"}.`);
  }
  return out;
}
