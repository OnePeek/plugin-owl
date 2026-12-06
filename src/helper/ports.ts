// The helper's ports (hexagonal): what it needs from the sender, the vault and the hooks' state, as small interfaces.
// The helper owns the job ledger and the policy; the adapters (send/, record/, spool/, keystore/, project/) fill these.
import type { JobKind, JobWindow } from "../jobs/id.js";
import type { Report } from "../jobs/states.js";
import type { ProblemReason, Reason } from "../reasons.js";

/** HeartbeatRequest (contract), content-free. */
export interface HeartbeatBody {
  state: "working" | "paused" | "problem";
  reason?: ProblemReason;
  plugin_version: string;
  next_insight_at?: string;
  due_jobs: number;
  gave_up_jobs: number;
  waiting_review: number;
  projects?: HeartbeatProject[];
}

/** HeartbeatProject (contract): counts, and a label only when the person set it on this device since the last answer. */
export interface HeartbeatProject {
  project_ref: string;
  due: number;
  waiting_review: number;
  not_sent: number;
  not_sent_reason?: Reason;
  label?: string;
  label_set_at?: string;
  /** LLD 4e: Claude could not tell which commits are the person's here; the git email question waits for an answer. */
  past_waiting?: "no_git_email";
}

export interface ProjectCoverage {
  project_ref: string;
  /** The project's current label (newest change the server received); the device shows this one. */
  label?: string;
  past: "none" | "covered" | "gave_up";
  last_daily_date: string | null;
  last_hourly_at: string | null;
  jobs_today: { daily: number; past: number };
}

/** HeartbeatResponse (contract). */
export interface HeartbeatAnswer {
  project_key: string;
  server_time: string;
  server_date: string;
  projects: ProjectCoverage[];
  acked_job_ids: string[];
  /** LLD 4e cadence: the helper cadence the server wants (300 to 86400 s); absent: 1800 s. */
  insight_interval_seconds?: number;
}

/** How GET git-emails ended (LLD 4e "Git email"). */
export type GitEmailsEnd =
  | { kind: "ok"; github: "connected" | "not_connected"; emails: string[] }
  | { kind: "wait"; retryAfterMs: number }
  | { kind: "offline" }
  | { kind: "needs_signin" };

/** How a heartbeat call ended. The sender maps HTTP answers to these (LLD section 4c delivery table, 6.3). */
export type HeartbeatEnd =
  | { kind: "ok"; answer: HeartbeatAnswer }
  | { kind: "wait"; retryAfterMs: number } // 429
  | { kind: "offline" } // network error or 5xx: tried again at the next tick
  | { kind: "needs_signin" } // 401 after one refresh, or the key store locked (F13, F14)
  | { kind: "disconnected" }; // 403 install_disconnected or key_revoked: the sender finishes the disconnect or wipe

/** How one queued job's send ended. */
export type Delivery =
  | { job_id: string; kind: "acked" } // 200, or 409 job_already_recorded
  | { job_id: string; kind: "refused"; code: Reason } // other 4xx: gave_up server_refused (F12)
  | { job_id: string; kind: "later" } // 5xx, offline, 429: stays queued (F1, F17)
  | { job_id: string; kind: "dropped" }; // deleted unsent: the project is out, or the consent or the Yes changed

export interface Server {
  heartbeat(body: HeartbeatBody): Promise<HeartbeatEnd>;
  /** LLD 4e: the person's GitHub addresses for the git email question. Optional: a Server without it offers none. */
  gitEmails?(): Promise<GitEmailsEnd>;
  /** The signed disconnect call (empty body): `done` also when the server had it already. */
  disconnect(): Promise<{ kind: "done" } | { kind: "wait"; retryAfterMs: number } | { kind: "offline" } | { kind: "needs_signin" }>;
}

/** The written reports, before and after signing. `put` must be idempotent by job id (a crash between put and the move). */
export interface Outbox {
  /** Builds, filters and stores the job's one report for sending (part of the spool); throws on a write error. */
  put(job: { id: string; kind: JobKind; project_ref: string; window: JobWindow }, report: Report): void | Promise<void>;
  has(jobId: string): boolean;
  /** Sends what waits, in order; one entry per job it tried. */
  drain(): Promise<{ deliveries: Delivery[]; problem?: "needs_signin" | "disconnected" }>;
  /** What the server refused since `since` (ms), hourly, daily and past alike, by project folder: the heartbeat's `not_sent`. */
  notSent?(since: number): NotSent[];
}

/** One report the server refused: its project's folder (stays on the device), the reason and when it was made. */
export interface NotSent {
  root: string;
  reason: Reason;
  at: number;
}

/** An included project on this device: its folder and the server date it was included. */
export interface IncludedProject {
  root: string;
  included_on: string;
}

export interface Local {
  /** Account and install of the signed-in person; undefined when signed out (the helper does nothing). */
  identity(): { account_ref: string; install_id: string } | undefined;
  /** The project key in the vault, and its keeper (a heartbeat may bring a new one). */
  projectKey(): string | undefined;
  saveProjectKey(key: string): void;
  /** Included projects, with insights Yes, not off. */
  projects(): IncludedProject[];
  paused(): boolean;
  /** The next eligible hourly ask among open projects (from the hooks' plain files), if any. */
  nextHourlyAt(): string | undefined;
  /** After an answered heartbeat: the server clock for the hooks (ask/clock.ts, F20). */
  noteServerClock?(serverTimeMs: number, deviceNow: number): void;
  /** Project labels the person set on this device since the last answered heartbeat (folder, label, device time). */
  pendingLabels(): { root: string; label: string; set_at: string }[];
  /** After an answered heartbeat: what it carried is sent; each answered label is adopted unless a newer change waits. */
  labelsAnswered(sent: { root: string; set_at: string }[], answered: { root: string; label: string }[]): void;
  /**
   * LLD 4e: the folders that wait for the person's git email (Claude could not tell their commits). Each gets the note the
   * hook reads (`notes/no-git-email/<choice key>`, `{since, label}`; `since` kept from the first pass that found it); every
   * other folder's note goes. Optional: a Local without it writes no notes.
   */
  noGitEmail?(roots: string[], at: string): void;
  /** LLD 4e: folders where the person answered the git email question with an address since the last pass (flag only). */
  emailPicks?(): { root: string; key: string }[];
  /** The pick was handled (a new past job made, or nothing waited): its flag goes. */
  dropEmailPick?(key: string): void;
  /** LLD 4e: keeps the GitHub addresses sealed for the question (never in a plain file, never logged). */
  saveEmailOffer?(offer: { date: string; github: "connected" | "not_connected"; emails: string[] }): void;
  /** The choice key of an included folder (notes/past-attempt/<choice key>). */
  choiceKey?(root: string): string | undefined;
  /** `notes/project-refs/<choice key>` = `{project_ref}` for each keyed included project; notes of projects no longer included go. Optional. */
  projectRefNotes?(refs: { root: string; ref: string; origin?: string }[]): void;
  pluginVersion: string;
}
