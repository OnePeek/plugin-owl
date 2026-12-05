// The past job of LLD section 4e: whole history, one run per project, an `attempt` number from the second past job of a
// project on, and the device-only end when Claude could not tell the person's commits. The helper calls these.
import { join } from "node:path";
import { readJson, writeJsonPrivate } from "../state/store.js";
import { jobId, pastWindow } from "./id.js";
import type { Ledger } from "./ledger.js";

/** `notes/past-attempt/<choice key>` = `{attempt}`; wiped with the ended marks (account switch, disconnect). */
export const pastAttemptDir = (root: string): string => join(root, "notes", "past-attempt");

const KEY = /^[0-9a-f]{64}$/;

/** The past job's attempt number for this project, 1 when none is kept. */
export function pastAttempt(root: string, choiceKey: string): number {
  const n = readJson<{ attempt?: unknown }>(join(pastAttemptDir(root), choiceKey), {}).attempt;
  return Number.isInteger(n) && (n as number) >= 1 ? (n as number) : 1;
}

/** After the person set a git email for a project whose past job ended `no_git_email`: its next attempt. */
export function nextPastAttempt(root: string, choiceKey: string): number {
  const next = pastAttempt(root, choiceKey) + 1;
  if (KEY.test(choiceKey)) writeJsonPrivate(join(pastAttemptDir(root), choiceKey), { attempt: next });
  return next;
}

export interface PastProject {
  ref: string;
  included_on: string;
  attempt: number;
}

/** Writes one project's past job; its id, or undefined when it exists, was acked, or ended here (its `.ended` mark). */
export function makePastJob(ledger: Ledger, o: { account_ref: string; owl_version: string; at: string; acked?: ReadonlySet<string> }, p: PastProject): string | undefined {
  const window = pastWindow(p.included_on);
  const id = jobId({ account_ref: o.account_ref, project_ref: p.ref, kind: "past", window, attempt: p.attempt });
  if (o.acked?.has(id)) return undefined;
  return ledger.create({ id, kind: "past", project_ref: p.ref, window, next_try: o.at, owl_version: o.owl_version, made_at: o.at }) ? id : undefined;
}

/**
 * LLD 4e "Author unknown": a running past job whose answer had `author_unknown: true` and no items ends `gave_up`
 * `no_git_email` on the device only (no report is sent; server coverage stays none).
 */
export const endNoGitEmail = (ledger: Ledger, id: string, at: string): ReturnType<Ledger["move"]> => ledger.move(id, "gave_up", { reason: "no_git_email", last_error: "no_git_email" }, at);
