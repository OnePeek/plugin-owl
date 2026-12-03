// What 0.1.0 left on this computer is wiped (decision 201): its queues, its unsent drafts and its pending v2 records. Receipts,
// keys, sign-in and the chain head stay. 0.2.0 never uses `queue/` or `work/`, so whatever is there is old; a helper of an
// open 0.1.0 session can still write some, so this runs at every start of a helper or command and may run any number of times.
import { rmSync } from "node:fs";
import type { Event, Spool } from "../spool/index.js";
import type { Paths } from "../paths.js";
import { removeDir } from "./remove.js";
import { readJson, writeJsonPrivate } from "./store.js";

/** The old files that need no key. Safe before sign-in. */
export function wipeOldFiles(paths: Paths): void {
  for (const d of [paths.queueDir, paths.workDir]) removeDir(d);
  rmSync(paths.consentFile, { force: true });
}

/**
 * The events that stay. A record with a receipt stays as it is. One that was signed with no receipt may be stored by the
 * server: only its place and hashes stay (no content), and the server is asked before that seq is used (engine.ts).
 */
export function kept(events: Event[], keepBound: boolean): Event[] {
  const byId = new Map<string, Event[]>();
  for (const e of events) byId.set(e.id, [...(byId.get(e.id) ?? []), e]);
  const last = new Map<string, number>(); // newest seq with a receipt, per install
  for (const e of events) if (e.t === "sent") last.set(e.receipt.install_id, Math.max(last.get(e.receipt.install_id) ?? 0, e.receipt.seq));
  const out: Event[] = [];
  for (const [id, own] of byId) {
    if (own.some((e) => e.t === "sent") || own[0]!.t === "lost" || own[0]!.t === "damaged" || (keepBound && own[0]!.t === "pending" && own[0]!.install_id !== undefined)) {
      out.push(...own);
      continue;
    }
    const signed = own.filter((e) => e.t === "signed").pop();
    if (!signed || signed.t !== "signed" || signed.env.record.seq <= (last.get(signed.install_id) ?? 0)) continue;
    const { seq, prev_hash } = signed.env.record;
    out.push({ t: "lost", id, at: signed.at, install_id: signed.install_id, seq, prev_hash, record_hash: signed.env.record_hash });
  }
  return out;
}

/**
 * The spool without what must never be sent. An entry that cannot be opened goes too: its place stays, so `verify` still
 * reports it. A spool of which nothing opens is left alone (it may belong to another key; nothing in it can be sent).
 */
export function wipeSpool(spool: Spool, keepBound: boolean): void {
  const { events, firstBadLine } = spool.events();
  if (events.length === 0) return;
  const keep = kept(events, keepBound);
  const same = new Set(events);
  if (firstBadLine === undefined && keep.length === events.length && keep.every((e) => same.has(e))) return;
  if (firstBadLine !== undefined && !keep.some((e) => e.t === "damaged")) keep.unshift({ t: "damaged", id: "damaged", at: 0, line: firstBadLine });
  spool.rewrite(keep);
}

/** Called with the file lock held. */
export function migrate(paths: Paths, spool: Spool): void {
  wipeOldFiles(paths);
  wipeSpool(spool, true);
  const { summaries_consent, ...rest } = readJson<Record<string, unknown>>(paths.controlsFile, {});
  if (summaries_consent !== undefined) writeJsonPrivate(paths.controlsFile, rest); // the old yes never carries over (AIP-C1)
}

/** A new install on this device: nothing that was waiting may be sent under it (called with the file lock held). */
export function dropUnsent(paths: Paths, spool: Spool, otherAccount: boolean): void {
  wipeOldFiles(paths);
  wipeSpool(spool, false);
  if (otherAccount) rmSync(paths.stateFile, { force: true }); // the other person's project choices and pause
}
