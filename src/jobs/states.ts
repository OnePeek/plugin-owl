// The job record and its state machine (LLD section 4c "Job ledger"). Pure: no file is touched here.
//   due -> running -> written -> queued -> acked
// `gave_up` (the server refused the report) and `dropped` (project off, revoke, sign-out, a new project key) also end a job.
// Any open job may become `acked` when coverage says the server stored it (F2). A crash or a new Owl version sends `running`
// and `written` back to `due` (F3, F19); a failed run sends `running` back to `due` with its next try.
import type { GaveUpReason } from "../reasons.js";
import type { RunItem } from "../run/answer.js";
import type { JobKind, JobWindow } from "./id.js";

export const LEDGER_FORMAT = 1;

export const JOB_STATES = ["due", "running", "written", "queued", "acked", "gave_up", "dropped"] as const;
export type JobState = (typeof JOB_STATES)[number];

export const ENDED: ReadonlySet<JobState> = new Set<JobState>(["acked", "gave_up", "dropped"]);
/** Counted as `due_jobs` in the heartbeat. */
export const OPEN: ReadonlySet<JobState> = new Set<JobState>(["due", "running", "written", "queued"]);

const NEXT: Record<JobState, readonly JobState[]> = {
  due: ["running", "written", "acked", "dropped"], // written: no input, outcome empty without a run
  running: ["due", "written", "acked", "dropped"],
  written: ["queued", "due", "acked", "dropped"],
  queued: ["acked", "gave_up", "dropped"],
  acked: [],
  gave_up: [],
  dropped: [],
};

export const JOB_WAITS = ["no_git_email"] as const;
export type JobWait = (typeof JOB_WAITS)[number];

export const canMove = (from: JobState, to: JobState): boolean => NEXT[from].includes(to);

/** What one job reports (RecordV4 outcome). Content exists only for `insights`. */
export type Report =
  | { outcome: "insights"; items: RunItem[]; skills: string[] }
  | { outcome: "empty" }
  | { outcome: "gave_up"; reason: GaveUpReason };

/** One ledger file: content-free (no item text, no path). Times are ISO strings on the server clock (F20). */
export interface Job {
  format: number;
  id: string;
  kind: JobKind;
  project_ref: string;
  window: JobWindow;
  state: JobState;
  /** Background runs started for this job (R6: at most HELPER.maxRuns). */
  attempts: number;
  /** Not run before this time. */
  next_try: string;
  /** A short, content-free cause: a run ending (`timeout`, `crash`, `unparsed`) or a server reason code. */
  last_error?: string;
  /**
   * A due daily or past job that may not run yet (LLD 4d): `no_git_email` while the project has no git user.email. It is
   * never ended for it and starts no run; each pass looks again, and the mark goes once the job runs.
   */
  wait?: JobWait;
  /** Set once the job is written; `gave_up` carries its GaveUpReason. */
  outcome?: Report["outcome"];
  reason?: GaveUpReason;
  /** The Owl version that made or last wrote it (F19). */
  owl_version: string;
  made_at: string;
  ended_at?: string;
}

export function isJob(v: unknown): v is Job {
  if (!v || typeof v !== "object") return false;
  const j = v as Partial<Job>;
  return (
    j.format === LEDGER_FORMAT &&
    typeof j.id === "string" && /^[0-9a-f]{64}$/.test(j.id) &&
    (j.kind === "hourly" || j.kind === "daily" || j.kind === "past") &&
    typeof j.project_ref === "string" &&
    typeof j.window?.from === "string" && typeof j.window?.to === "string" &&
    JOB_STATES.includes(j.state as JobState) &&
    Number.isInteger(j.attempts) &&
    typeof j.next_try === "string" && typeof j.owl_version === "string" && typeof j.made_at === "string" &&
    (j.wait === undefined || JOB_WAITS.includes(j.wait))
  );
}
