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
  running: ["due", "written", "acked", "gave_up", "dropped"], // gave_up: no_git_email, on the device only (LLD 4e)
  written: ["queued", "due", "acked", "dropped"],
  queued: ["acked", "gave_up", "dropped"],
  acked: [],
  gave_up: [],
  dropped: [],
};

/**
 * LLD 4e: a past run that could not tell the person's commits ends `gave_up` here only: no report is sent, so the server's
 * GaveUpReason is unchanged and its coverage stays `none`.
 */
export type DeviceEnd = "no_git_email";

export const canMove = (from: JobState, to: JobState): boolean => NEXT[from].includes(to);

/** What one job reports (RecordV4 outcome). Content exists only for `insights`. */
export type Report =
  | { outcome: "insights"; items: RunItem[]; skills: string[]; held?: number }
  // held: how many items the answer screen dropped before this report was made (a count only; the outbox adds it to `withheld`)
  | { outcome: "empty"; held?: number }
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
  /** Set once the job is written; `gave_up` carries its GaveUpReason, or `no_git_email` when it ended on the device only. */
  outcome?: Report["outcome"];
  reason?: GaveUpReason | DeviceEnd;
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
    typeof j.next_try === "string" && typeof j.owl_version === "string" && typeof j.made_at === "string"
  );
}
