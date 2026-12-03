// The encrypted, append-only spool (AIP-D5, D9). Every line is AES-256-GCM sealed with its line number as associated data,
// so a reordered, removed or altered line fails to open. Entries are events; the state of an item is the fold of its
// events. Drafts are unsigned; a record is signed only inside a send, under the file lock (AIP-D12), so DISCARD can still
// replace any unsent draft with a content-free chain entry without a gap. Every append happens under that lock: the line
// index is part of the associated data, so two writers at once would seal two lines with the same index.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { open, seal } from "../keystore/crypto.js";
import type { Commit, Usage } from "../record/usage.js";
import type { Insight } from "../record/insight.js";
import type { SignedRecord } from "../sign/chain.js";

export interface Draft {
  session_ref: string;
  created_at_device: string;
  tool_version: string;
  usage: Usage;
  commits: Commit[];
  insight?: Insight;
}
export interface Receipt {
  install_id: string;
  record_hash: string;
  seq: number;
  server_time: string;
  server_sig: string;
  receipt_key_id: string;
}

export type Event =
  | { t: "pending"; id: string; at: number; eligible_at: number; draft: Draft; project?: string; install_id?: string }
  | { t: "discard"; id: string; at: number }
  | { t: "signed"; id: string; at: number; install_id: string; env: SignedRecord }
  /** A server answer other than a receipt or a network error: the signed bytes are void and the draft is re-derived (AIP-D12). */
  | { t: "unsigned"; id: string; at: number }
  | { t: "sent"; id: string; at: number; receipt: Receipt }
  | { t: "held"; id: string; at: number; reason: string }
  /** A v2 record that may have been sent but has no receipt (state/migrate.ts): its place and hashes, no content. */
  | { t: "lost"; id: string; at: number; install_id: string; seq: number; prev_hash: string; record_hash: string }
  /** The server said it holds that record. */
  | { t: "stored"; id: string; at: number }
  | { t: "dropped"; id: string; at: number; why: string }
  /** An entry that could not be opened was here (state/migrate.ts): only its line is known. */
  | { t: "damaged"; id: string; at: number; line: number };

export type ItemState = "pending" | "discard" | "signed" | "sent" | "held" | "dropped" | "lost" | "stored";
/** What the draft will become when it is signed: the session record, a `discarded` entry, or a `held` entry. */
export type Intent = "session" | "discard" | "held";
export interface Item {
  id: string;
  state: ItemState;
  intent: Intent;
  project?: string;
  /** The install the draft was made for; a draft of another install, or of none (v2), is never sent. */
  boundTo?: string;
  created: number;
  eligibleAt: number;
  draft?: Draft;
  signed?: SignedRecord;
  installId?: string;
  receipt?: Receipt;
  /** Set for an item that began as a lost receipt. */
  lost?: { seq: number; prev_hash: string; record_hash: string };
  reason?: string;
}

export interface Head {
  seq: number;
  record_hash: string;
}

export class Spool {
  constructor(private file: string, private key: Buffer) {}

  private lines(): string[] {
    return existsSync(this.file) ? readFileSync(this.file, "utf8").split("\n").filter(Boolean) : [];
  }

  append(ev: Event): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const n = this.lines().length;
    const half = n > 0 && !readFileSync(this.file, "utf8").endsWith("\n"); // a write that was cut off: never joined to this one
    appendFileSync(this.file, (half ? "\n" : "") + seal(this.key, Buffer.from(JSON.stringify(ev)), `spool:${n}`) + "\n", { mode: 0o600 });
    chmodSync(this.file, 0o600);
  }

  /** Replaces the whole file with these events, atomically (state/migrate.ts; the lock is held). */
  rewrite(events: Event[]): void {
    if (events.length === 0) {
      rmSync(this.file, { force: true });
      return;
    }
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, events.map((ev, n) => seal(this.key, Buffer.from(JSON.stringify(ev)), `spool:${n}`) + "\n").join(""), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  /** Every event in order, plus the index of the first line that failed to open (edit, removal or reorder). */
  events(): { events: Event[]; firstBadLine: number | undefined } {
    const events: Event[] = [];
    let bad: number | undefined;
    this.lines().forEach((l, i) => {
      try {
        events.push(JSON.parse(open(this.key, l, `spool:${i}`).toString("utf8")) as Event);
      } catch {
        bad ??= i;
      }
    });
    return { events, firstBadLine: bad };
  }

  items(): Item[] {
    const m = new Map<string, Item>();
    for (const e of this.events().events) {
      if (e.t === "pending") {
        m.set(e.id, { id: e.id, state: "pending", intent: "session", created: e.at, eligibleAt: e.eligible_at, draft: e.draft, ...(e.project ? { project: e.project } : {}), ...(e.install_id ? { boundTo: e.install_id } : {}) });
        continue;
      }
      if (e.t === "lost") {
        m.set(e.id, { id: e.id, state: "lost", intent: "held", created: e.at, eligibleAt: 0, installId: e.install_id, lost: { seq: e.seq, prev_hash: e.prev_hash, record_hash: e.record_hash } });
        continue;
      }
      let it = m.get(e.id);
      if (!it && e.t === "sent") {
        // its earlier entries were damaged: the receipt alone still says which record the server holds
        it = { id: e.id, state: "sent", intent: "session", created: e.at, eligibleAt: 0 };
        m.set(e.id, it);
      }
      if (!it) continue;
      if (e.t === "discard") {
        // a discard reaches every draft that is not signed yet (pending, or held by the cleaner)
        if (it.state === "pending" || it.state === "held") {
          it.state = "discard";
          it.intent = "discard";
          delete it.reason;
        }
      } else if (e.t === "signed") {
        it.state = "signed";
        it.signed = e.env;
        it.installId = e.install_id;
      } else if (e.t === "unsigned") {
        if (it.state !== "signed") continue;
        delete it.signed;
        delete it.installId;
        it.state = it.intent === "discard" ? "discard" : it.intent === "held" ? "held" : "pending";
      } else if (e.t === "sent") {
        it.state = "sent";
        it.receipt = e.receipt;
        it.installId ??= e.receipt.install_id;
      } else if (e.t === "held") {
        it.state = "held";
        it.intent = "held";
        it.reason = e.reason;
      } else if (e.t === "stored") {
        it.state = "stored";
        delete it.signed; // the question was refused: the server holds the lost record at this seq
      } else if (e.t === "dropped") {
        it.state = "dropped";
        it.reason = e.why;
      }
    }
    return [...m.values()].sort((a, b) => a.created - b.created);
  }

  /** The newest record of this install that the server holds or was sent: the chain head the next record must extend. */
  head(installId: string): Head | undefined {
    const heads = this.items().filter((i) => i.installId === installId).flatMap((i): Head[] => (i.signed ? [{ seq: i.signed.record.seq, record_hash: i.signed.record_hash }] : i.receipt ? [{ seq: i.receipt.seq, record_hash: i.receipt.record_hash }] : i.state === "stored" && i.lost ? [i.lost] : []));
    return heads.sort((a, b) => a.seq - b.seq).pop();
  }

  /** Records only the server holds (a lost receipt): their place and hashes. */
  stored(installId: string): Map<number, { prev_hash: string; record_hash: string }> {
    return new Map(this.items().flatMap((i) => (i.state === "stored" && i.lost && i.installId === installId ? [[i.lost.seq, i.lost] as const] : [])));
  }

  chain(installId: string): SignedRecord[] {
    return this.items().filter((i) => i.signed && i.installId === installId).map((i) => i.signed!).sort((a, b) => a.record.seq - b.record.seq);
  }
}
