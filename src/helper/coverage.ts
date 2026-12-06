// Coverage sync (LLD section 4c "Server coverage", "Job ledger"): the server is the source of truth for what is done.
// From a fresh heartbeat answer the helper (1) takes the server clock (F20), (2) keeps a new project key and drops the
// open, not yet queued daily and past jobs of refs that no longer exist (a queued report is the sender's), (3) marks every
// local job the server stored as acked (F2), (4) drops a due past job the server already covers (LLD 4e), and (5) makes
// the missing past and daily jobs (F4: a lost ledger is rebuilt here; a project waiting for a git email gets no past job). Acked jobs are never made again, and there is at most one open daily job per project.
import { originUrl, type GitExec } from "../git/log.js";
import { dailyWindow, jobId, projectRef, type JobKind, type JobWindow } from "../jobs/id.js";
import type { Ledger } from "../jobs/ledger.js";
import { OPEN, type Job } from "../jobs/states.js";
import type { ServerClock } from "./heartbeat.js";
import { makePast, type PastJobs } from "./past.js";
import type { HeartbeatAnswer, Local, ProjectCoverage } from "./ports.js";

/** An included project with its keyed ref (the ref is all that leaves the laptop). */
export interface RefProject {
  ref: string;
  root: string;
  included_on: string;
  /** The origin URL as git gave it. In memory only: the helper learns the owner and repository names from it (LLD 4e "Private names"). */
  origin?: string;
}

export async function refProjects(local: Local, git: GitExec, key: string): Promise<RefProject[]> {
  const out: RefProject[] = [];
  for (const p of local.projects()) {
    const origin = await originUrl(git, p.root);
    out.push({ ref: projectRef(key, origin, p.root), root: p.root, included_on: p.included_on, ...(origin === undefined ? {} : { origin }) });
  }
  return out;
}

const NONE = (ref: string): ProjectCoverage => ({ project_ref: ref, past: "none", last_daily_date: null, last_hourly_at: null, jobs_today: { daily: 0, past: 0 } });

export interface SyncDeps {
  ledger: Ledger;
  local: Local;
  git: GitExec;
  clock: ServerClock;
  past: PastJobs;
  /** Refs that wait for the person's git email: no past job is made for them until the email is set (LLD 4e). */
  wanted?: ReadonlySet<string>;
}

export interface Synced {
  projects: RefProject[];
  /** Stored reports today, summed over projects (the server's side of the caps). */
  storedToday: { daily: number; past: number };
  made: string[];
  /** Refs whose past work the server covers or gave up (LLD 4e: no past job is written for them before a heartbeat). */
  covered: string[];
}

export async function syncCoverage(a: HeartbeatAnswer, d: SyncDeps): Promise<Synced> {
  d.clock.set(a.server_time);
  const now = d.clock.now();
  const at = new Date(now).toISOString();
  const keyChanged = d.local.projectKey() !== a.project_key;
  if (keyChanged) d.local.saveProjectKey(a.project_key);
  const projects = await refProjects(d.local, d.git, a.project_key);
  const refs = new Set(projects.map((p) => p.ref));
  const acked = new Set(a.acked_job_ids);

  for (const j of d.ledger.scan().jobs) {
    if (!OPEN.has(j.state)) continue;
    if (acked.has(j.id)) await d.ledger.move(j.id, "acked", {}, at);
    else if (keyChanged && j.kind !== "hourly" && j.state !== "queued" && !refs.has(j.project_ref)) await d.ledger.move(j.id, "dropped", { last_error: "project_key_changed" }, at);
  }

  const id = d.local.identity();
  const made: string[] = [];
  if (!id) return { projects, storedToday: sumToday(a), made, covered: coveredRefs(a) };
  const open = d.ledger.scan().jobs.filter((j) => OPEN.has(j.state));
  const make = (kind: JobKind, ref: string, window: JobWindow): void => {
    const jid = jobId({ account_ref: id.account_ref, project_ref: ref, kind, window });
    if (acked.has(jid)) return;
    if (d.ledger.create({ id: jid, kind, project_ref: ref, window, next_try: at, owl_version: d.local.pluginVersion, made_at: at })) made.push(jid);
  };
  const covered = new Set(coveredRefs(a));
  // LLD 4e "Heartbeat order" step 3: a past job written before the heartbeat for a project the server already covers goes
  for (const j of open) if (j.kind === "past" && j.state === "due" && covered.has(j.project_ref)) await d.ledger.move(j.id, "dropped", { last_error: "covered" }, at);
  for (const p of projects) {
    const cov = a.projects.find((c) => c.project_ref === p.ref) ?? NONE(p.ref);
    if (cov.past === "none" && !d.wanted?.has(p.ref)) {
      const jid = makePast({ ledger: d.ledger, past: d.past, account_ref: id.account_ref, owl_version: d.local.pluginVersion, at, acked }, p);
      if (jid) made.push(jid);
    }
    if (!open.some((j: Job) => j.kind === "daily" && j.project_ref === p.ref)) {
      const w = dailyWindow(a.server_date, cov.last_daily_date, p.included_on);
      if (w) make("daily", p.ref, w);
    }
  }
  return { projects, storedToday: sumToday(a), made, covered: [...covered] };
}

const coveredRefs = (a: HeartbeatAnswer): string[] => a.projects.filter((c) => c.past !== "none").map((c) => c.project_ref);

function sumToday(a: HeartbeatAnswer): { daily: number; past: number } {
  return a.projects.reduce((s, p) => ({ daily: s.daily + p.jobs_today.daily, past: s.past + p.jobs_today.past }), { daily: 0, past: 0 });
}
