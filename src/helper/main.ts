// The detached helper (LLD section 4c "The helper"): started by a hook, it does one pass and leaves (no resident daemon).
// One pass, under the machine lock (F7):
//   1. recover the ledger: damaged files go (F4), a run cut off goes back to due (F3), a job made by another Owl version is
//      run again (F19), a written report already stored for sending moves on, and review waits past 7 days end as No;
//   2. LLD 4e heartbeat order: a git email the person picked makes the project's next past attempt, then the past job of
//      each included project is written BEFORE the heartbeat, so its `due_jobs` and `projects` count it;
//   3. heartbeat when due (`min(cadence, 15 min)`), then coverage sync from its answer (F2, F4, F20), which drops a past
//      job the server already covers;
//   4. at the cadence (`max(300, insight_interval_seconds)`, 1800 s when absent) or at session start: due daily and past
//      runs, one at a time, within the caps (R6) and never after a known stop that day (F9), then send what waits and
//      record each answer (F1, F12, F17);
//   5. the git email wait (LLD 4e): the hook's notes, and the GitHub addresses fetched at most once a server day;
//   6. write the plain status file the hooks and owl_status read.
// Every side effect is a port (ports.ts) or a file under the Owl data folder, so each fault is injected in tests.
import { HELPER } from "../config.js";
import { join } from "node:path";
import type { GitExec } from "../git/log.js";
import { nextTry, RunCaps, type RunKind } from "../jobs/caps.js";
import { Ledger, type LedgerIo } from "../jobs/ledger.js";
import { endNoGitEmail } from "../jobs/past.js";
import { OPEN, type Job, type JobState, type Report } from "../jobs/states.js";
import { afterReview, answeredYes, splitForReview, type WaitingStore } from "../jobs/waiting.js";
import type { Paths } from "../paths.js";
import type { ProblemReason } from "../reasons.js";
import { runJob, type JobRun, type RunPorts } from "../run/job.js";
import { screenWhole } from "../clean/v3.js";
import { readJson, writeJsonPrivate } from "../state/store.js";
import { refProjects, syncCoverage, type RefProject, type Synced } from "./coverage.js";
import { HeartbeatTimer, heartbeatBody, ServerClock, statusFile, writeStatus } from "./heartbeat.js";
import { HelperLock, type Alive } from "./lock.js";
import { EmailWanted, PastCovered, pastJobs, writePastFirst, type PastJobs } from "./past.js";
import type { HeartbeatBody, HeartbeatProject, Local, Outbox, Server } from "./ports.js";
import { insightsSince, noteInsights, sessionMark } from "./since.js";

export type RunSetup = Pick<RunPorts, "runner" | "claude" | "env" | "templates" | "reported" | "addresses" | "mac" | "timeoutMs">;

export interface HelperDeps {
  paths: Pick<Paths, "root" | "jobsDir" | "helperDir">;
  local: Local;
  server: Server;
  outbox: Outbox;
  /** Undefined: no review store (then flagged daily and past items are left out, as a No). */
  waiting?: WaitingStore;
  git: GitExec;
  /** The run's ports but the run-start hook, which the helper fills. */
  run: RunSetup;
  /** The jobs side's past attempts (default: src/jobs/past.ts on the Owl data folder). */
  past?: PastJobs;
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
  private readonly covered: PastCovered;
  private readonly wanted: EmailWanted;
  private readonly past: PastJobs;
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
    this.covered = PastCovered.in(d.paths.helperDir);
    this.wanted = EmailWanted.in(d.paths.helperDir);
    this.past = d.past ?? pastJobs(d.paths.root, d.local);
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
      const now = this.localNow();
      const key = this.d.local.projectKey();
      const refs = key ? await refProjects(this.d.local, this.d.git, key) : undefined;
      this.refs = refs;
      if (refs) await this.guard(async () => this.beforeHeartbeat(refs));
      const synced = await this.heartbeat(o.sessionStart ?? false, key, refs);
      if (synced === "disconnected") return "disconnected";
      if (o.sessionStart || this.timer.workDue(now)) {
        await this.guard(() => this.runDue(synced));
        if ((await this.send()) === "disconnected") return "disconnected";
        if (synced) this.timer.worked(now);
      }
      await this.guard(async () => this.noteWaits());
      if (synced) await this.guard(() => this.fetchOffer());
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
  private async heartbeat(sessionStart: boolean, key: string | undefined, refs: RefProject[] | undefined): Promise<Synced | undefined | "disconnected"> {
    const now = this.localNow();
    if (!this.timer.due(now, sessionStart)) return undefined;
    // per-project counts and labels need the keyed refs: before the first answer brings the key, none are listed
    const labels = refs ? this.d.local.pendingLabels().filter((l) => refs.some((p) => p.root === l.root)) : [];
    const end = await this.d.server.heartbeat(this.body(this.lastProblem(), refs, labels));
    switch (end.kind) {
      case "ok": {
        this.timer.sent(now, end.answer.insight_interval_seconds);
        this.d.local.noteServerClock?.(Date.parse(end.answer.server_time), now);
        const wanted = new Set(this.wanted.all().keys());
        const synced = await syncCoverage(end.answer, { ledger: this.ledger, local: this.d.local, git: this.d.git, clock: this.clock, past: this.past, wanted });
        this.refs = synced.projects;
        this.covered.set(synced.covered);
        this.wanted.keep(new Set(synced.projects.map((p) => p.ref)));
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
      case "items": {
        if (r.author_unknown && r.items.length === 0 && j.kind !== "hourly") {
          // LLD 4e: Claude could not tell the person's commits. The project waits for the git email question; a past job
          // ends here only (no report, so server coverage stays none); a daily job is sent empty, so the day moves on.
          this.wanted.add(j.project_ref, this.clock.date());
          if (j.kind === "past") return void (await endNoGitEmail(this.ledger, j.id, at));
          return this.write(j, { outcome: "empty" });
        }
        // LLD 4e "Private names": the names Claude declared and the unknown capitalised name rule, on the whole answer, once;
        // the declared names end here. The outbox screens again with the names this computer learned.
        const whole = screenWhole(r.items, r.skills, r.private_names);
        const dropped = r.items.length - whole.items.length;
        const held = dropped > 0 ? { held: dropped } : {};
        const { kept, flagged } = splitForReview(whole.items);
        if (flagged.length > 0 && this.d.waiting && j.kind !== "hourly") {
          this.d.waiting.put({ job_id: j.id, kind: j.kind, project_ref: j.project_ref, state: "waiting_review", kept, flagged, skills: whole.skills, made_at: at, root, ...held });
          await this.ledger.move(j.id, "written", { outcome: "insights" }, at);
          return;
        }
        return this.write(j, kept.length > 0 ? { outcome: "insights", items: kept, skills: whole.skills, ...held } : { outcome: "empty", ...held });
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
    }
  }

  /**
   * LLD 4e heartbeat order step 1. First a git email the person picked in Claude: the project waits no more, and when its
   * past work is not covered its next past attempt is kept (a new job id). Then the past job of each included project the
   * server has not covered, so the first heartbeat already counts it.
   */
  private beforeHeartbeat(refs: RefProject[]): void {
    const id = this.d.local.identity();
    for (const pick of this.d.local.emailPicks?.() ?? []) {
      const p = refs.find((x) => x.root === pick.root);
      if (p && this.wanted.has(p.ref)) {
        if (!this.covered.refs().has(p.ref)) this.past.next(p.root);
        this.wanted.remove(p.ref);
      }
      this.d.local.dropEmailPick?.(pick.key);
    }
    if (!id) return;
    const known = new Set(this.wanted.all().keys());
    writePastFirst({ ledger: this.ledger, past: this.past, account_ref: id.account_ref, owl_version: this.d.local.pluginVersion, at: this.at() }, refs, this.covered.refs(), known);
  }

  /** The folders that wait for the person's git email (LLD 4e): the hook's notes follow them each pass. */
  private noteWaits(): void {
    if (!this.d.local.noGitEmail || !this.refs) return;
    const waits = this.wanted.all();
    this.d.local.noGitEmail(this.refs.filter((p) => waits.has(p.ref)).map((p) => p.root), this.at());
  }

  /**
   * LLD 4e "Git email" (decision 1045): while a project waits, the person's GitHub addresses are fetched at most once a
   * server day and kept sealed for the question. A 429 also counts for the day. Addresses are never logged.
   */
  private async fetchOffer(): Promise<void> {
    if (this.wanted.all().size === 0 || !this.d.server.gitEmails || !this.d.local.saveEmailOffer) return;
    const file = join(this.d.paths.helperDir, "git-emails.json");
    const date = this.clock.date();
    if (readJson<{ date?: unknown }>(file, {}).date === date) return;
    const r = await this.d.server.gitEmails();
    if (r.kind === "ok") this.d.local.saveEmailOffer({ date, github: r.github, emails: r.emails });
    if (r.kind === "ok" || r.kind === "wait") writeJsonPrivate(file, { date });
    if (r.kind === "needs_signin") this.problem = "sign_in_again";
  }

  /** written -> stored for sending -> queued. A crash between the two is mended by recover (outbox.has). */
  private async write(j: Job, report: Report, lastError?: string): Promise<void> {
    const at = this.at();
    const patch = { outcome: report.outcome, ...(report.outcome === "gave_up" ? { reason: report.reason } : {}), ...(lastError ? { last_error: lastError } : {}) };
    if (j.state !== "written" && !(await this.ledger.move(j.id, "written", patch, at))) return;
    await this.d.outbox.put(j, report);
    if (report.outcome === "insights") noteInsights(this.d.paths.helperDir, j.id, report.items.length);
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
    const wanted = this.wanted.all();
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
        // LLD 4e: Claude could not tell the person's commits here; the git email question waits (the web Owl page shows why)
        ...(wanted.has(p.ref) ? { past_waiting: "no_git_email" as const } : {}),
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
      const body = this.body(this.problem ?? this.caps.stopped(this.clock.date()), refs);
      const wanted = this.wanted.all();
      // LLD 4e: what happened since the person's last session (counts only) and, per project, whether the email is wanted
      const mark = sessionMark(this.d.paths.root);
      const since = insightsSince(this.d.paths.helperDir, this.ledger.scan().jobs, mark);
      const projects = body.projects?.map((p) => ({ ...p, email_wanted: wanted.has(p.project_ref) }));
      writeStatus(this.d.paths.helperDir, { ...body, ...(projects ? { projects } : {}), insights_since_session: since.insights, past_done_since_session: since.pastDone, session_mark: mark ?? null } as HeartbeatBody, this.clock.now());
    } catch (e) {
      if (!isDiskFull(e)) throw e;
    }
  }
}
