// The detached helper (LLD section 4c "The helper"): started by a hook, it does one pass and leaves (no resident daemon).
// One pass, under the machine lock (F7):
//   1. recover the ledger: damaged files go (F4), a run cut off goes back to due (F3), a job made by another Owl version is
//      run again (F19), a written report already stored for sending moves on, and review waits past 7 days end as No;
//   2. heartbeat when due, then coverage sync from its answer (F2, F4, F20);
//   3. due daily and past runs, one at a time, within the caps (R6) and never after a known stop that day (F9); a project
//      with no git user.email keeps its job due with a wait and gets a note the hook shows (LLD 4d);
//   4. send what waits and record each answer (F1, F12, F17);
//   5. write the plain status file the hooks and owl_status read.
// Every side effect is a port (ports.ts) or a file under the Owl data folder, so each fault is injected in tests.
import { HELPER } from "../config.js";
import type { GitExec } from "../git/log.js";
import { nextTry, RunCaps, type RunKind } from "../jobs/caps.js";
import { Ledger, type LedgerIo } from "../jobs/ledger.js";
import { OPEN, type Job, type JobState, type Report } from "../jobs/states.js";
import { afterReview, answeredYes, splitForReview, type WaitingStore } from "../jobs/waiting.js";
import type { Paths } from "../paths.js";
import type { ProblemReason } from "../reasons.js";
import { runJob, type JobRun, type RunPorts } from "../run/job.js";
import { readJson } from "../state/store.js";
import { refProjects, syncCoverage, type RefProject, type Synced } from "./coverage.js";
import { HeartbeatTimer, heartbeatBody, ServerClock, statusFile, writeStatus } from "./heartbeat.js";
import { HelperLock, type Alive } from "./lock.js";
import type { HeartbeatBody, HeartbeatProject, Local, Outbox, Server } from "./ports.js";

export type RunSetup = Pick<RunPorts, "runner" | "claude" | "env" | "template" | "reported" | "timeoutMs">;

export interface HelperDeps {
  paths: Pick<Paths, "jobsDir" | "helperDir">;
  local: Local;
  server: Server;
  outbox: Outbox;
  /** Undefined: no review store (then flagged daily and past items are left out, as a No). */
  waiting?: WaitingStore;
  git: GitExec;
  /** The run's ports but the git port and the run-start hook, which the helper fills. */
  run: RunSetup;
  /** The laptop clock (only to measure the server clock's offset and the heartbeat interval). */
  localNow?: () => number;
  ledgerIo?: LedgerIo;
  alive?: Alive;
}

export type PassEnd = "busy" | "signed_out" | "disconnected" | "done";

const isDiskFull = (e: unknown): boolean => ["ENOSPC", "EDQUOT"].includes((e as NodeJS.ErrnoException)?.code ?? "");
const ORDER: Record<string, number> = { past: 0, daily: 1 };

/**
 * Where a job left by an earlier pass goes (F3, F19): a cut-off run and a written job with no stored report and no review
 * wait run again; a stored report moves on to queued; a job of another Owl version is run by this one.
 */
export function recovery(j: Job, version: string, stored: boolean, waiting: boolean): { to: JobState; patch: { owl_version?: string } } | undefined {
  const mine = j.owl_version === version;
  const v = mine ? {} : { owl_version: version };
  if (j.state === "running") return { to: "due", patch: v };
  if (j.state === "written" && stored) return { to: "queued", patch: {} };
  if (j.state === "written" && (!mine || !waiting)) return { to: "due", patch: v };
  if (j.state === "due" && !mine) return { to: "due", patch: v };
  return undefined;
}

export class Helper {
  private readonly ledger: Ledger;
  private readonly clock: ServerClock;
  private readonly timer: HeartbeatTimer;
  private readonly caps: RunCaps;
  private readonly localNow: () => number;
  private problem: ProblemReason | undefined;
  /** This pass's included projects with their keyed refs, once known (for the status file's per-project lines). */
  private refs: RefProject[] | undefined;
  private lock: HelperLock | undefined;

  constructor(private readonly d: HelperDeps) {
    this.localNow = d.localNow ?? Date.now;
    this.ledger = new Ledger(d.paths.jobsDir, d.ledgerIo);
    this.clock = ServerClock.in(d.paths.helperDir, this.localNow);
    this.timer = HeartbeatTimer.in(d.paths.helperDir);
    this.caps = RunCaps.in(d.paths.helperDir);
  }

  private at(): string {
    return new Date(this.clock.now()).toISOString();
  }

  async pass(o: { sessionStart?: boolean } = {}): Promise<PassEnd> {
    this.lock = HelperLock.take(HelperLock.fileIn(this.d.paths.helperDir), { ...(this.d.alive ? { alive: this.d.alive } : {}) });
    if (!this.lock) return "busy";
    try {
      if (!this.d.local.identity()) return "signed_out";
      this.problem = undefined;
      this.refs = undefined;
      await this.guard(() => this.recover());
      const synced = await this.heartbeat(o.sessionStart ?? false);
      if (synced === "disconnected") return "disconnected";
      await this.guard(() => this.runDue(synced));
      if (synced) await this.guard(async () => this.noteWaits(synced));
      if ((await this.send()) === "disconnected") return "disconnected";
      this.ledger.prune(this.clock.now(), HELPER.keepMs);
      await this.writeStatus();
      return "done";
    } finally {
      this.lock.release();
    }
  }

  /** F18: a full disk stops this step, leaves no partial file and is shown as Problem disk_full. */
  private async guard(step: () => Promise<void>): Promise<void> {
    try {
      await step();
    } catch (e) {
      if (!isDiskFull(e)) throw e;
      this.problem = "disk_full";
    }
  }

  private async recover(): Promise<void> {
    this.ledger.repair();
    const at = this.at();
    const version = this.d.local.pluginVersion;
    for (const j of this.ledger.scan().jobs) {
      const m = recovery(j, version, this.d.outbox.has(j.id), this.d.waiting?.get(j.id) !== undefined);
      if (m) await this.ledger.move(j.id, m.to, m.patch, at);
    }
    for (const w of this.d.waiting?.expired(this.clock.now(), HELPER.keepMs) ?? []) {
      const job = this.ledger.get(w.job_id);
      if (job?.state === "written") await this.write(job, afterReview(w, answeredYes(w))); // what was answered counts; the rest is No
      this.d.waiting?.remove(w.job_id);
    }
    // the review box answered every flagged item of a job: its one report is written now
    for (const w of this.d.waiting?.all() ?? []) {
      const yes = answeredYes(w);
      if (!yes) continue;
      const job = this.ledger.get(w.job_id);
      if (job?.state === "written") await this.write(job, afterReview(w, yes));
      this.d.waiting?.remove(w.job_id);
    }
  }

  /** Heartbeat when due; coverage sync from a fresh answer. Returns the projects and today's stored counts, if fresh. */
  private async heartbeat(sessionStart: boolean): Promise<Synced | undefined | "disconnected"> {
    const now = this.localNow();
    if (!this.timer.due(now, sessionStart)) return undefined;
    // per-project counts and labels need the keyed refs: before the first answer brings the key, none are listed
    const key = this.d.local.projectKey();
    const refs = key ? await refProjects(this.d.local, this.d.git, key) : undefined;
    this.refs = refs;
    const labels = refs ? this.d.local.pendingLabels().filter((l) => refs.some((p) => p.root === l.root)) : [];
    const end = await this.d.server.heartbeat(this.body(this.lastProblem(), refs, labels));
    switch (end.kind) {
      case "ok": {
        this.timer.sent(now);
        this.d.local.noteServerClock?.(Date.parse(end.answer.server_time), now);
        const synced = await syncCoverage(end.answer, { ledger: this.ledger, local: this.d.local, git: this.d.git, clock: this.clock });
        this.refs = synced.projects;
        // a label sent under a key the server has replaced went with an old ref: it waits for the next heartbeat
        const sent = key === end.answer.project_key ? labels.map((l) => ({ root: l.root, set_at: l.set_at })) : [];
        const roots = new Map(synced.projects.map((p) => [p.ref, p.root]));
        const answered = end.answer.projects.flatMap((c) => (c.label !== undefined && roots.has(c.project_ref) ? [{ root: roots.get(c.project_ref)!, label: c.label }] : []));
        this.d.local.labelsAnswered(sent, answered);
        return synced;
      }
      case "wait":
        this.timer.waitUntil(now + end.retryAfterMs);
        return undefined;
      case "needs_signin":
        this.problem = "sign_in_again";
        return undefined;
      case "disconnected":
        return "disconnected";
      case "offline":
        return undefined;
    }
  }

  /** Due runs need a fresh coverage answer: without it the server's caps and dates are unknown, so nothing runs. */
  private async runDue(synced: Synced | undefined): Promise<void> {
    if (!synced || this.d.local.paused()) return;
    const date = this.clock.date();
    const roots = new Map(synced.projects.map((p: RefProject) => [p.ref, p.root]));
    const due = this.ledger
      .scan()
      .jobs.filter((j): j is Job & { kind: RunKind } => j.state === "due" && j.kind !== "hourly" && Date.parse(j.next_try) <= this.clock.now())
      .sort((a, b) => (ORDER[a.kind] ?? 2) - (ORDER[b.kind] ?? 2) || a.made_at.localeCompare(b.made_at));
    for (const j of due) {
      if (this.caps.stopped(date) || !this.lock?.touch()) break;
      if (!this.caps.allows(j.kind, date, synced.storedToday)) continue;
      const root = roots.get(j.project_ref);
      if (root === undefined) {
        await this.ledger.move(j.id, "dropped", { last_error: "project_out" }, this.at()); // project off or no longer included
        continue;
      }
      const running = await this.ledger.move(j.id, "running", {}, this.at());
      if (!running) continue;
      const result = await runJob(j, root, {
        ...this.d.run,
        git: this.d.git,
        beforeRun: async () => {
          this.caps.count(j.kind, date);
          await this.ledger.move(j.id, "running", { attempts: j.attempts + 1 }, this.at()).catch(() => undefined);
        },
      });
      await this.settle(running, result, root);
    }
  }

  /** Records how one run ended (LLD section 4c). */
  private async settle(j: Job, r: JobRun, root: string): Promise<void> {
    const at = this.at();
    const runs = this.ledger.get(j.id)?.attempts ?? j.attempts;
    switch (r.kind) {
      case "empty":
        return this.write(j, { outcome: "empty" });
      case "items": {
        const { kept, flagged } = splitForReview(r.items);
        if (flagged.length > 0 && this.d.waiting && j.kind !== "hourly") {
          this.d.waiting.put({ job_id: j.id, kind: j.kind, project_ref: j.project_ref, state: "waiting_review", kept, flagged, skills: r.skills, made_at: at, root });
          await this.ledger.move(j.id, "written", { outcome: "insights" }, at);
          return;
        }
        return this.write(j, kept.length > 0 ? { outcome: "insights", items: kept, skills: r.skills } : { outcome: "empty" });
      }
      case "retry": {
        const next = nextTry(runs, this.clock.now());
        if (next) await this.ledger.move(j.id, "due", { next_try: next, last_error: r.why }, at);
        else await this.write(j, { outcome: "gave_up", reason: "attempts_exhausted" }, r.why);
        return;
      }
      case "stop":
        // F9: the job stays due and keeps its attempt; no new run today.
        this.caps.stop(r.problem, this.clock.date());
        this.problem = r.problem;
        await this.ledger.move(j.id, "due", { attempts: j.attempts, last_error: r.problem }, at);
        return;
      case "update_needed":
        this.problem = "update_needed";
        return this.write(j, { outcome: "gave_up", reason: "update_needed" }, "update_needed");
      case "wait":
        // LLD 4d: no git user.email. No run started and none counted; the job stays due, as it was, and is looked at again
        // at the next pass. It never ends for this and is never filled from other authors.
        await this.ledger.move(j.id, "due", { attempts: j.attempts, next_try: j.next_try, wait: r.reason }, at);
        return;
    }
  }

  /** The folders whose daily or past job waits for a git user.email (LLD 4d): the hook's notes follow them each pass. */
  private noteWaits(synced: Synced): void {
    if (!this.d.local.noGitEmail) return;
    const waits = new Set(this.ledger.scan().jobs.filter((j) => j.state === "due" && j.wait === "no_git_email").map((j) => j.project_ref));
    this.d.local.noGitEmail(synced.projects.filter((p) => waits.has(p.ref)).map((p) => p.root), this.at());
  }

  /** written -> stored for sending -> queued. A crash between the two is mended by recover (outbox.has). */
  private async write(j: Job, report: Report, lastError?: string): Promise<void> {
    const at = this.at();
    const patch = { outcome: report.outcome, ...(report.outcome === "gave_up" ? { reason: report.reason } : {}), ...(lastError ? { last_error: lastError } : {}) };
    if (j.state !== "written" && !(await this.ledger.move(j.id, "written", patch, at))) return;
    await this.d.outbox.put(j, report);
    await this.ledger.move(j.id, "queued", j.state === "written" ? patch : {}, at);
  }

  private async send(): Promise<"disconnected" | undefined> {
    const r = await this.d.outbox.drain();
    const at = this.at();
    for (const x of r.deliveries) {
      if (x.kind === "acked") await this.ledger.move(x.job_id, "acked", {}, at);
      else if (x.kind === "dropped") await this.ledger.move(x.job_id, "dropped", { last_error: "not_sent" }, at);
      else if (x.kind === "refused") await this.ledger.move(x.job_id, "gave_up", { reason: "server_refused", last_error: x.code }, at);
    }
    if (r.problem === "needs_signin") this.problem = "sign_in_again";
    return r.problem === "disconnected" ? "disconnected" : undefined;
  }

  /** What the server last heard is carried into the next heartbeat until a pass ends without it. */
  private lastProblem(): ProblemReason | undefined {
    return this.caps.stopped(this.clock.date()) ?? readJson<{ reason?: ProblemReason }>(statusFile(this.d.paths.helperDir), {}).reason;
  }

  /** Labels only for the heartbeat itself: the plain status file lists projects by keyed ref and counts, never a label. */
  private body(problem: ProblemReason | undefined, refs?: RefProject[], labels: { root: string; label: string; set_at: string }[] = []): HeartbeatBody {
    const jobs = this.ledger.scan().jobs;
    const base = heartbeatBody({
      jobs,
      waitingReview: this.d.waiting?.count() ?? 0,
      paused: this.d.local.paused(),
      ...(problem ? { problem } : {}),
      pluginVersion: this.d.local.pluginVersion,
      now: this.clock.now(),
      ...(this.d.local.nextHourlyAt() ? { nextHourlyAt: this.d.local.nextHourlyAt() as string } : {}),
    });
    if (!refs || refs.length === 0) return base;
    const waiting = this.d.waiting?.all() ?? [];
    const refused = this.d.outbox.notSent?.(this.localNow() - HELPER.keepMs) ?? [];
    const projects = refs.slice(0, 200).map((p): HeartbeatProject => {
      const l = labels.find((x) => x.root === p.root);
      const mine = refused.filter((r) => r.root === p.root).sort((a, b) => b.at - a.at);
      return {
        project_ref: p.ref,
        due: jobs.filter((j) => j.project_ref === p.ref && OPEN.has(j.state)).length,
        waiting_review: waiting.filter((w) => w.project_ref === p.ref).length,
        not_sent: mine.length,
        ...(mine[0] ? { not_sent_reason: mine[0].reason } : {}),
        ...(l ? { label: l.label, label_set_at: l.set_at } : {}),
        // LLD 4d: the project's daily or past job waits for a git user.email (the web Owl page shows why)
        ...(jobs.some((j) => j.project_ref === p.ref && j.state === "due" && j.wait === "no_git_email") ? { past_waiting: "no_git_email" as const } : {}),
      };
    });
    return { ...base, projects };
  }

  /** The status file (contract "Local files"): the heartbeat body with `projects[]` (and `past_waiting`), no labels. */
  private async writeStatus(): Promise<void> {
    const key = this.refs ? undefined : this.d.local.projectKey();
    const refs = this.refs ?? (key ? await refProjects(this.d.local, this.d.git, key) : undefined);
    // owl_status's project -> job ref notes, only once the key is known (no key: nothing keyed, nothing dropped)
    if (refs) await this.guard(async () => this.d.local.projectRefNotes?.(refs));
    try {
      writeStatus(this.d.paths.helperDir, this.body(this.problem ?? this.caps.stopped(this.clock.date()), refs), this.clock.now());
    } catch (e) {
      if (!isDiskFull(e)) throw e;
    }
  }
}
