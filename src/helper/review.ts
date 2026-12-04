// The waiting store as the review box needs it (LLD 4c "Review box"): P1's sealed store of flagged daily and past items, plus
// the plain per-project markers the hooks read (ask/waiting.ts), plus the review tool's port (WaitingReviewStore). The
// helper puts and removes; the review tool lists and records answers. Answers only mark the entry: the helper writes the
// job's one report at its next pass (recover), so the review tool and the drain never touch the ledger or the sender.
import type { Paths } from "../paths.js";
import { allChoices } from "../project/choices.js";
import type { Box } from "../state/store.js";
import { clearWaiting, markWaiting, WAITING_MAX_MS, type ReviewAnswer, type WaitingReviewItem, type WaitingReviewStore } from "../ask/waiting.js";
import { WaitingStore, type Waiting } from "../jobs/waiting.js";

const itemId = (jobId: string, i: number): string => `${jobId}:${i}`;
const parseId = (id: string): { jobId: string; i: number } | undefined => {
  const m = /^([0-9a-f]{64}):(\d{1,3})$/.exec(id);
  return m ? { jobId: m[1]!, i: Number(m[2]) } : undefined;
};

export class ReviewWaitingStore extends WaitingStore implements WaitingReviewStore {
  constructor(box: Box, private readonly paths: Pick<Paths, "root">) {
    super(box);
  }

  /** The choice ref of a folder: the marker's name. */
  private refOf(root: string | undefined): string | undefined {
    return root === undefined ? undefined : allChoices(this.box).find((c) => c.path === root)?.ref;
  }

  /** Marks or clears the project's marker from what still waits unanswered. */
  private mark(root: string | undefined): void {
    const ref = this.refOf(root);
    if (!ref) return;
    const open = this.all().filter((w) => w.root === root && stillOpen(w));
    if (open.length === 0) clearWaiting(this.paths, ref);
    else markWaiting(this.paths, ref, Math.min(...open.map((w) => Date.parse(w.made_at))));
  }

  override put(w: Waiting): void {
    super.put(w);
    this.mark(w.root);
  }

  override remove(jobId: string): void {
    const root = this.get(jobId)?.root;
    super.remove(jobId);
    this.mark(root);
  }

  /** Flagged items still to answer, not answered ones. */
  override count(): number {
    return this.all().reduce((n, w) => n + w.flagged.filter((_, i) => w.answers?.[String(i)] === undefined).length, 0);
  }

  async waiting(projectRef: string, now: number): Promise<WaitingReviewItem[]> {
    const root = allChoices(this.box).find((c) => c.ref === projectRef)?.path;
    if (root === undefined) return [];
    return this.all()
      .filter((w) => w.root === root && now - Date.parse(w.made_at) < WAITING_MAX_MS)
      .flatMap((w) => w.flagged.flatMap((f, i): WaitingReviewItem[] => (w.answers?.[String(i)] === undefined ? [{ id: itemId(w.job_id, i), kind: w.kind, projectRef, topic: f.topic, text: f.text, at: Date.parse(w.made_at) }] : [])))
      .sort((a, b) => a.at - b.at);
  }

  async settle(answers: readonly ReviewAnswer[], _now: number): Promise<void> {
    const byJob = new Map<string, ReviewAnswer[]>();
    for (const a of answers) {
      const p = parseId(a.id);
      if (p) byJob.set(p.jobId, [...(byJob.get(p.jobId) ?? []), a]);
    }
    for (const [jobId, list] of byJob) {
      const w = this.get(jobId);
      if (!w) continue;
      const got = { ...(w.answers ?? {}) };
      for (const a of list) {
        const i = parseId(a.id)!.i;
        if (i < w.flagged.length && got[String(i)] === undefined) got[String(i)] = a.yes;
      }
      super.put({ ...w, answers: got });
      this.mark(w.root);
    }
  }
}

const stillOpen = (w: Waiting): boolean => w.flagged.some((_, i) => w.answers?.[String(i)] === undefined);
