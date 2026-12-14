// Daily and past items Claude flagged (`ask_user`) wait here, sealed, for the review box (LLD section 4c "Review box";
// decision 688): state `waiting_review`, at most 7 days. The job stays `written` meanwhile. The review box (P2) answers
// with the item numbers the person said Yes to; closed, unanswered or older than 7 days is No for every flagged item.
// Either way the job's one report is then `insights` with the kept items, or `empty` when none is kept.
import { existsSync, rmSync } from "node:fs";
import type { Box } from "../state/store.js";
import type { RunItem } from "../run/answer.js";
import type { JobKind } from "./id.js";
import type { Report } from "./states.js";

export interface Waiting {
  job_id: string;
  kind: Exclude<JobKind, "hourly">;
  project_ref: string;
  state: "waiting_review";
  /** Items that need no review. */
  kept: RunItem[];
  flagged: RunItem[];
  skills: string[];
  made_at: string;
  /** How many items the answer screen dropped (a count only). */
  held?: number;
  /** The project's folder (stays on this computer): the review box finds the project's items by it. */
  root?: string;
  /** The person's answers so far, by index in `flagged`; when every flagged item has one, the helper writes the report. */
  answers?: Record<string, boolean>;
  /** Items put in a review box, by index in `flagged`, with the time: never offered again; unanswered when the box is over, a No. */
  offered?: Record<string, number>;
}

/** Every flagged item has an answer: the indexes said Yes to, else undefined. */
export function answeredYes(w: Waiting): Set<number> | undefined {
  const a = w.answers ?? {};
  if (!w.flagged.every((_, i) => typeof a[String(i)] === "boolean")) return undefined;
  return new Set(w.flagged.flatMap((_, i) => (a[String(i)] ? [i] : [])));
}

const DIR = "waiting";

/** The report once the review is over: `yes` holds the indexes in `flagged` the person said Yes to. */
export function afterReview(w: Waiting, yes: ReadonlySet<number> = new Set()): Report {
  const items = [...w.kept, ...w.flagged.filter((_, i) => yes.has(i))];
  const held = w.held ? { held: w.held } : {};
  return items.length > 0 ? { outcome: "insights", items, skills: w.skills, ...held } : { outcome: "empty", ...held };
}

/** Splits a run's items: nothing flagged is a report now; anything flagged waits for review. */
export function splitForReview(items: RunItem[]): { kept: RunItem[]; flagged: RunItem[] } {
  return { kept: items.filter((i) => !i.ask_user), flagged: items.filter((i) => i.ask_user) };
}

/** For the status answers: a job whose flagged items still wait for review, by the entry's presence alone (never opened). */
export const heldForReview =
  (box: Box) =>
  (jobId: string): boolean =>
    existsSync(box.path(`${DIR}/${box.name(jobId)}`));

export class WaitingStore {
  constructor(protected readonly box: Box) {}

  private rel(jobId: string): string {
    return `${DIR}/${this.box.name(jobId)}`;
  }

  put(w: Waiting): void {
    this.box.write(this.rel(w.job_id), w);
  }

  get(jobId: string): Waiting | undefined {
    return this.box.read<Waiting>(this.rel(jobId));
  }

  all(): Waiting[] {
    return this.box.readAll<Waiting>(DIR).all;
  }

  /** For the heartbeat's `waiting_review`: flagged items, not jobs. */
  count(): number {
    return this.all().reduce((n, w) => n + w.flagged.length, 0);
  }

  remove(jobId: string): void {
    rmSync(this.box.path(this.rel(jobId)), { force: true });
  }

  /** Entries older than `keepMs`: their review is over (No). */
  expired(now: number, keepMs: number): Waiting[] {
    return this.all().filter((w) => now - Date.parse(w.made_at) > keepMs);
  }
}
