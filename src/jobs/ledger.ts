// The job ledger (LLD section 4c): one plain, content-free file per job under `jobs/`.
// - Made with an exclusive create that is atomic WITH its content (temp file, then a hard link that fails when the job
//   exists), so two makers of one job id cannot both win and nobody reads a half-written job (F3, F7).
// - A state change runs under the job's own lock: read, check the move, write a temp file, rename it over the job.
// - A file that does not parse or has another ledger format is damaged: it is removed and the job made again from server
//   coverage (F4). Acked jobs are never made again: coverage lists their ids. A past job that ended only here (refused or
//   dropped: the server never stored it, so coverage still says past "none") leaves an empty `<id>.ended` mark when it is
//   pruned, so it is not made again every week.
// - Writes go through `LedgerIo` so a full disk (F18) can be injected; a failed write leaves no partial file.
import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withLock } from "../cli/lock.js";
import { canMove, ENDED, isJob, LEDGER_FORMAT, type Job, type JobState } from "./states.js";

export interface LedgerIo {
  /** Writes a whole new file (mode 0600); throws on any failure (ENOSPC included). */
  write(file: string, data: string): void;
}
export const realIo: LedgerIo = { write: (file, data) => writeFileSync(file, data, { mode: 0o600, flag: "wx" }) };

export type NewJob = Omit<Job, "format" | "state" | "attempts" | "made_at"> & { made_at: string };

const NAME = /^([0-9a-f]{64})\.json$/;

export class Ledger {
  constructor(readonly dir: string, private readonly io: LedgerIo = realIo) {}

  private file(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  private endedMark(id: string): string {
    return join(this.dir, `${id}.ended`);
  }

  private temp(id: string, data: string): string {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = join(this.dir, `${id}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
    try {
      this.io.write(tmp, data);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
    return tmp;
  }

  /** True for exactly one maker of this id; false when the job exists (in any state) or ended here and was pruned. */
  create(n: NewJob): boolean {
    if (this.endedHere(n.id)) return false;
    const job: Job = { ...n, format: LEDGER_FORMAT, state: "due", attempts: 0 };
    const tmp = this.temp(n.id, JSON.stringify(job));
    try {
      linkSync(tmp, this.file(n.id));
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw e;
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  get(id: string): Job | undefined {
    try {
      const j: unknown = JSON.parse(readFileSync(this.file(id), "utf8"));
      return isJob(j) && j.id === id ? j : undefined;
    } catch {
      return undefined;
    }
  }

  has(id: string): boolean {
    try {
      readFileSync(this.file(id));
      return true;
    } catch {
      return false;
    }
  }

  /** Every readable job, and the ids of damaged files (F4). Temp files of a cut-off write are not jobs. */
  scan(): { jobs: Job[]; damaged: string[] } {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return { jobs: [], damaged: [] };
    }
    const jobs: Job[] = [];
    const damaged: string[] = [];
    for (const n of names) {
      const m = NAME.exec(n);
      if (!m) continue;
      const j = this.get(m[1] as string);
      if (j) jobs.push(j);
      else damaged.push(m[1] as string);
    }
    return { jobs, damaged };
  }

  /** Removes damaged files and the temp files a crash left (F3, F4). Returns how many damaged jobs were removed. */
  repair(): number {
    const { damaged } = this.scan();
    for (const id of damaged) rmSync(this.file(id), { force: true });
    try {
      for (const n of readdirSync(this.dir)) if (n.endsWith(".tmp")) rmSync(join(this.dir, n), { force: true });
    } catch {
      // no folder: nothing to repair
    }
    return damaged.length;
  }

  /**
   * Moves a job to `to` with `patch`, under its lock. Undefined when the job is gone or damaged, the move is not allowed
   * (another process moved it first), or the lock was not had. Ended jobs carry `ended_at`. A wait (LLD 4d) stays only
   * on a due job: it is kept unless the patch names it (`wait: undefined` clears it), and any other state drops it.
   */
  async move(id: string, to: JobState, patch: Partial<Pick<Job, "attempts" | "next_try" | "last_error" | "outcome" | "reason" | "owl_version" | "wait">> = {}, at = new Date().toISOString()): Promise<Job | undefined> {
    const r = await withLock(`${this.file(id)}.lock`, () => {
      const cur = this.get(id);
      const same = cur?.state === to && !ENDED.has(to); // a patch without a move (attempts counted at run start)
      if (!cur || (!same && !canMove(cur.state, to))) return undefined;
      const next: Job = { ...cur, ...patch, state: to, ...(ENDED.has(to) ? { ended_at: at } : {}) };
      if (to !== "due" || next.wait === undefined) delete next.wait;
      renameSync(this.temp(id, JSON.stringify(next)), this.file(id));
      return next;
    }, 5_000);
    return r.ok ? r.value : undefined;
  }

  private endedHere(id: string): boolean {
    try {
      readFileSync(this.endedMark(id));
      return true;
    } catch {
      return false;
    }
  }

  /** Ended jobs older than `keepMs` go (they are 7 days in the LLD); open jobs stay. A past job not acked keeps its mark. */
  prune(now: number, keepMs: number): void {
    for (const j of this.scan().jobs) {
      if (!j.ended_at || now - Date.parse(j.ended_at) <= keepMs) continue;
      if (j.kind === "past" && j.state !== "acked") {
        try {
          this.io.write(this.endedMark(j.id), "");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST") continue; // no mark written: the job stays, so it is not made again
        }
      }
      rmSync(this.file(j.id), { force: true });
    }
  }

  /** Account switch or disconnect: no job stays. */
  wipe(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}
