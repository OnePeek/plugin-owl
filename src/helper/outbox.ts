// The helper's Outbox (ports.ts) on the existing spool and sender: one written job report becomes one job draft in the
// spool (filtered and recorded here), the engine signs and sends it with the v3 chain (no second sender), and how each job
// ended is read back from the spool states. Idempotent by job id: a crash between put and the ledger move puts nothing twice.
// The only file of its own is a plain list of job ids put and not yet ended (no content, no path).
import { join } from "node:path";
import { learnNames, readBlocklist, readOriginNames } from "../clean/learned.js";
import { screenV3, type V3Names } from "../clean/v3.js";
import type { Ctx } from "../cli/ctx.js";
import { send as engineSend, type ProjectRefs, type SendOptions, type SendOutcome } from "../cli/engine.js";
import { withLock } from "../cli/lock.js";
import type { JobKind, JobWindow } from "../jobs/id.js";
import type { Report } from "../jobs/states.js";
import { allChoices, offNames, yesOf, type Choice } from "../project/choices.js";
import { jobContent, type Content } from "../record/build.js";
import { REASONS, type Reason } from "../reasons.js";
import type { Item } from "../spool/index.js";
import { Box, readJson, writeJsonPrivate } from "../state/store.js";
import type { Delivery, NotSent, Outbox } from "./ports.js";

export interface OutboxDeps {
  ctx: Ctx;
  /** The keyed ref of each included project, to its folder (coverage sync makes them). */
  refs: () => ProjectRefs | Promise<ProjectRefs>;
  /** The plain list of job ids put and not yet ended. */
  listFile: string;
  /** The engine's send; a test may count the calls. */
  send?: (ctx: Ctx, opts: SendOptions) => Promise<SendOutcome>;
  /** The names that must not appear; default: learned from the project folder, the blocklist and the off names. */
  names?: (root: string, box: Box) => Promise<V3Names | undefined>;
}

type JobRef = { id: string; kind: JobKind; project_ref: string; window: JobWindow };

export const jobItemId = (jobId: string): string => `job:${jobId}`;
const withheldId = (jobId: string): string => `job:${jobId}:withheld`;
const LOCK_WAIT_MS = 30_000;

async function defaultNames(ctx: Ctx, root: string, box: Box): Promise<V3Names | undefined> {
  const off = offNames(box);
  if (!off) return undefined; // unknown: a left-out name could slip through
  const key = allChoices(box).find((c) => c.path === root)?.key;
  return { ...(await learnNames(root, readBlocklist(join(ctx.paths.policyDir, "blocklist.json")), key === undefined ? [] : readOriginNames(box, key))), off };
}

const asReason = (r: string | undefined): Reason => ((REASONS as readonly string[]).includes(r ?? "") ? (r as Reason) : "schema_invalid");

/** How one job's draft ended, from its spool item (undefined: deleted, the project is out or the consent is gone). */
export function deliveryOf(jobId: string, it: Item | undefined): Delivery {
  if (!it) return { job_id: jobId, kind: "dropped" };
  const gap = it.signed?.record.kind === "held" || it.signed?.record.kind === "expired";
  if (it.state === "sent") return it.held || gap ? { job_id: jobId, kind: "refused", code: asReason(it.reason ?? (it.signed?.record.kind === "expired" ? "record_too_old" : undefined)) } : { job_id: jobId, kind: "acked" };
  if (it.state === "stored") return { job_id: jobId, kind: "acked" };
  if (it.state === "dropped") return it.reason === "job_already_recorded" ? { job_id: jobId, kind: "acked" } : { job_id: jobId, kind: "dropped" };
  return { job_id: jobId, kind: "later" };
}

export class SpoolOutbox implements Outbox {
  constructor(private d: OutboxDeps) {}

  private list(): string[] {
    const v = readJson<unknown>(this.d.listFile, []);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && /^[0-9a-f]{64}$/.test(x)) : [];
  }

  private remember(jobId: string): void {
    const l = this.list();
    if (!l.includes(jobId)) writeJsonPrivate(this.d.listFile, [...l, jobId]);
  }

  private inSpool(jobId: string): boolean {
    return this.d.ctx.spool.items().some((i) => i.id === jobItemId(jobId));
  }

  has(jobId: string): boolean {
    return this.list().includes(jobId) || this.inSpool(jobId);
  }

  /** Filters the report's text, records the job draft (and a `withheld` count for what the filter took out). Throws when it cannot be recorded now. */
  async put(job: JobRef, report: Report): Promise<void> {
    const { ctx } = this.d;
    if (this.inSpool(job.id)) return this.remember(job.id);
    const box = Box.open(ctx.paths);
    const installId = ctx.vault().install?.install_id;
    if (!box || !installId || box.who.installId !== installId) throw new Error("not_connected");
    const root = (await this.d.refs()).get(job.project_ref);
    const choice = root === undefined ? undefined : box.readAll<Choice>("choices").all.find((c) => c.path === root);
    if (!choice?.included) return this.remember(job.id); // the project is out: nothing is recorded, the job ends as dropped
    let r = report;
    // what the answer screen dropped before the report was made (LLD 4e "Private names")
    let held = r.outcome === "gave_up" ? 0 : (r.held ?? 0);
    if (r.outcome === "insights") {
      const names = await (this.d.names ? this.d.names(root!, box) : defaultNames(ctx, root!, box));
      if (!names) throw new Error("names_unreadable");
      const items = r.items.filter((i) => screenV3(i.text, names) === null);
      const skills = r.skills.filter((s) => screenV3(s, names) === null);
      held += r.items.length - items.length;
      r = items.length > 0 ? { outcome: "insights", items, skills } : { outcome: "empty" };
    }
    const { accountId, consentVersion } = box.who;
    const now = ctx.now();
    const draft = (content: Content) => ({ created_at_device: new Date(now).toISOString(), account_id: accountId, content, yes: yesOf(choice), project_id: choice.ref });
    const done = await withLock(ctx.paths.lockFile, () => {
      const known = new Set(ctx.spool.items().map((i) => i.id));
      if (!known.has(jobItemId(job.id))) ctx.spool.append({ t: "pending", id: jobItemId(job.id), at: now, install_id: installId, draft: draft(jobContent(job, r, consentVersion)) });
      if (held > 0 && !known.has(withheldId(job.id))) ctx.spool.append({ t: "pending", id: withheldId(job.id), at: now, install_id: installId, draft: { ...draft({ kind: "withheld", source: "filter", project_ref: choice.ref, count: held, consent_version: consentVersion }), project_id: choice.ref } });
    }, LOCK_WAIT_MS);
    if (!done.ok) throw new Error("busy");
    this.remember(job.id);
  }

  /** Refused items in the spool (held or gap entries), each named by its project choice's ref, mapped to the folder. */
  notSent(since: number): NotSent[] {
    const box = Box.open(this.d.ctx.paths);
    if (!box) return [];
    const choices = box.readAll<Choice>("choices").all;
    return this.d.ctx.spool.items().flatMap((it): NotSent[] => {
      const d = deliveryOf(it.id, it);
      if (d.kind !== "refused" || it.created < since) return [];
      const content = it.draft?.content as { project_ref?: unknown } | undefined;
      const ref = it.draft?.project_id ?? (typeof content?.project_ref === "string" ? content.project_ref : undefined);
      const root = ref === undefined ? undefined : choices.find((c) => c.ref === ref)?.path;
      return root === undefined ? [] : [{ root, reason: d.code, at: it.created }];
    });
  }

  async drain(): Promise<{ deliveries: Delivery[]; problem?: "needs_signin" | "disconnected" }> {
    const { ctx } = this.d;
    const ids = this.list();
    if (ids.length === 0) return { deliveries: [] };
    await (this.d.send ?? engineSend)(ctx, { refs: await this.d.refs() });
    const items = new Map(ctx.spool.items().map((i) => [i.id, i]));
    const deliveries = ids.map((id) => deliveryOf(id, items.get(jobItemId(id))));
    writeJsonPrivate(this.d.listFile, deliveries.filter((x) => x.kind === "later").map((x) => x.job_id));
    const blocked = ctx.controls().blocked;
    const problem = blocked === "revoked" || blocked === "disconnected" ? "disconnected" : blocked === "reconnect" || blocked === "scope" || blocked === "expired" ? "needs_signin" : undefined;
    return { deliveries, ...(problem ? { problem } : {}) };
  }
}
