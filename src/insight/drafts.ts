// Checked answers on this computer: the ready ones (for the helper to sign and send) and the ones that wait for the person's
// own yes. One file with a sealed part per owner, written whole under one lock. Every entry belongs to one install of one account; an entry of any
// other is never given out, and the next save that checked who is signed in deletes it. The lock is our own: the helper's may be held during a slow send.
import { createHash, hkdfSync, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { ASK_EVERY_MS } from "../ask/items.js";
import { screenV3, type V3Names } from "../clean/v3.js";
import { withLock } from "../cli/lock.js";
import { open, seal } from "../keystore/crypto.js";
import { boundTo, writeJsonPrivate } from "../state/store.js";
import { sameOwner, type Answered, type Owner, type ReadyDraft, type Settled, type WaitingItem } from "./types.js";

export { ASK_EVERY_MS };
export type DeleteReason = "consent_off" | "project_off" | "paused" | "off" | "revoked" | "disconnected" | "other_account";
export interface Change {
  ready: ReadyDraft[];
  waiting: WaitingItem[];
}
/** What waits on this computer stays small. Ready list full: a new answer is refused. Waiting list full: only doubtful items are dropped. */
export const MAX_READY = 200;
export const MAX_WAITING = 200;
/** Sealed lists by owner tag, so one owner's work can be deleted without the key. */
type Doc = Record<string, string>;
/** The install id in it is random, so the account cannot be guessed from a tag. */
const tagOf = (o: Owner): string => createHash("sha256").update(JSON.stringify([o.installId, o.accountId])).digest("hex").slice(0, 32);
const AAD = "owl-drafts";
const LOCK_WAIT_MS = 10_000;

export class Drafts {
  private readonly file: string;
  private readonly shownFile: string;
  private readonly lockFile: string;

  /** `key`: the master key, opened only when the file is read or written. */
  constructor(
    readonly dir: string,
    private readonly key: () => Promise<Buffer>,
  ) {
    this.file = join(dir, "drafts.enc");
    this.shownFile = join(dir, "last-shown.json");
    this.lockFile = join(dir, "lock");
  }

  /**
   * Reads, lets `fn` change the owner's lists, and writes them back, all under the lock. If `fn` throws, nothing is written.
   * Other owners' entries stay unless `fn` calls `dropOthers`. Only a caller that checked who is signed in under this lock may:
   * one that still holds an old owner would delete the new account's work. `onCommit` runs once, when all is ready to be put in
   * place; if it says no, nothing is written and the answer is null.
   */
  async change<T>(owner: Owner, fn: (c: Change, dropOthers: () => void, onCommit: (last: () => boolean) => void) => Promise<T> | T): Promise<T | null> {
    return this.locked(async () => {
      const key = await this.sealKey();
      const tag = tagOf(owner);
      const doc = this.readDoc();
      const c = this.openPart(key, doc, tag, owner);
      const before = JSON.stringify(c);
      let others = true;
      let commit = (): boolean => true;
      const value = await fn(c, () => (others = false), (last) => (commit = last));
      const changed = JSON.stringify(c) !== before;
      const rest: Doc = others ? { ...doc } : {};
      if (!changed && (others || Object.keys(doc).every((t) => t === tag))) return commit() ? value : null;
      if (changed || !doc[tag]) rest[tag] = seal(key, Buffer.from(JSON.stringify(c)), `${AAD}:${tag}`);
      else rest[tag] = doc[tag];
      if (c.ready.length + c.waiting.length === 0) delete rest[tag];
      return this.write(rest, commit) ? value : null;
    });
  }

  /** The drafts that are ready to sign. Read one, put it in the spool under its id, then `remove` it: a crash between repeats the id. */
  async list(owner: Owner): Promise<ReadyDraft[]> {
    return this.hasFile() ? ((await this.change(owner, (c) => c.ready)) ?? []) : [];
  }

  /** Gives a draft once and deletes it. */
  async take(owner: Owner, id: string): Promise<ReadyDraft | null> {
    return this.change(owner, (c) => {
      const at = c.ready.findIndex((d) => d.id === id);
      return at < 0 ? null : c.ready.splice(at, 1)[0]!;
    });
  }

  async remove(owner: Owner, id: string): Promise<void> {
    await this.take(owner, id);
  }

  /**
   * The oldest waiting items to show the person now, word for word: at most `max`, and none if any were shown in the last 3
   * days. Only items of the consent version that counts now. `settle`, under the lock: null when nothing may be offered now; `undrawn`, of the items marked before, those the
   * person never saw: they go to the end. The other marked ones are deleted: no answer is no. `last` puts the batch in place
   * with the marks; a no from it leaves everything as it was.
   */
  async claimWaiting(owner: Owner, now: number, max: number, allowed: (projectId: string, item: WaitingItem) => boolean, settle: () => Promise<Settled | null> = async () => ({ undrawn: [], last: () => true })): Promise<WaitingItem[]> {
    if (!this.hasFile()) return [];
    const shown = await this.change(owner, async (c, _others, onCommit) => {
      const last = this.lastShown(now);
      if (last !== undefined && last > now) writeJsonPrivate(this.shownFile, { at: now }); // the clock was wrong: wait 3 days from here
      if (last !== undefined && now - last < ASK_EVERY_MS) return [];
      const settled = await settle();
      if (!settled) return [];
      const again = c.waiting.filter((w) => w.shownAt !== undefined && settled.undrawn.includes(w.id));
      for (const w of again) delete w.shownAt;
      c.waiting = [...c.waiting.filter((w) => w.shownAt === undefined && !again.includes(w)), ...again];
      const bound = boundTo({ root: dirname(this.dir) });
      const current = (w: WaitingItem): boolean => !bound || w.consentVersion === bound.consentVersion;
      const show = c.waiting.filter((w) => current(w) && allowed(w.projectId, w)).slice(0, max);
      onCommit(() => settled.last(show));
      if (show.length === 0) return [];
      writeJsonPrivate(this.shownFile, { at: now }); // before anyone sees it: a crash here shows too little, never too much
      for (const w of show) w.shownAt = now;
      return show.map((w) => ({ ...w }));
    });
    return shown ?? [];
  }

  /** The person's own answer to an item they were shown. A yes goes through the filter again. `full`: the item stays and may be offered again. */
  async answer(owner: Owner, id: string, yes: boolean, now: number, names: V3Names): Promise<Answered> {
    const taken = await this.change(owner, (c): Answered => {
      const at = c.waiting.findIndex((w) => w.id === id && w.shownAt !== undefined);
      if (at < 0) return "gone";
      if (yes && c.ready.length >= MAX_READY) {
        delete c.waiting[at]!.shownAt;
        return "full";
      }
      const { topic, text, shownAt: _shown, ...asked } = c.waiting.splice(at, 1)[0]!;
      if (!yes || screenV3(text, names) !== null) return "no";
      // the yes was for this text only, so no skills and no commit ids go with it
      c.ready.push({ ...asked, id: randomUUID(), createdAt: now, items: [{ topic, text, asked: true }], skills: [], commitIds: [] });
      return "sent";
    });
    return taken ?? "gone";
  }

  /**
   * Deletes all that waits for this owner, or one project's. Call it AFTER the new choice is written: a save that is running
   * either ends first and is deleted here, or sees the new choice. A late call of an old helper never reaches another owner's
   * work. Deleting everything needs no key. The time of the last question stays, so turning things off and on never asks
   * sooner. Throws when it cannot be done now: the caller must say so or try again.
   */
  async deleteAll(owner: Owner, reason: DeleteReason, projectId?: string): Promise<void> {
    if (statSync(this.dir, { throwIfNoEntry: false }) === undefined) return;
    const key = reason === "project_off" && projectId !== undefined ? await this.sealKey().catch(() => undefined) : undefined;
    await this.locked(() => {
      for (const f of readdirSync(this.dir)) if (f.startsWith("drafts.enc.")) rmSync(join(this.dir, f), { force: true }); // a write that was cut off
      if (!this.hasFile()) return;
      const doc = this.readDoc();
      const tag = tagOf(owner);
      let left: Change = { ready: [], waiting: [] };
      if (key) {
        const all = this.openPart(key, doc, tag, owner);
        const other = (x: { projectId: string }): boolean => x.projectId !== projectId;
        left = { ready: all.ready.filter(other), waiting: all.waiting.filter(other) };
      } // without the key nobody can tell which are the project's: all go
      delete doc[tag];
      if (key && left.ready.length + left.waiting.length > 0) doc[tag] = seal(key, Buffer.from(JSON.stringify(left)), `${AAD}:${tag}`);
      if (Object.keys(doc).length === 0) rmSync(this.file, { force: true });
      else this.write(doc);
    });
  }

  private async sealKey(): Promise<Buffer> {
    return Buffer.from(hkdfSync("sha256", await this.key(), "", AAD, 32));
  }

  /** Undefined: never shown. A time that cannot be read counts as just now: never too early. */
  private lastShown(now: number): number | undefined {
    let raw: string;
    try {
      raw = readFileSync(this.shownFile, "utf8");
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT" ? undefined : now;
    }
    try {
      const { at } = JSON.parse(raw) as { at?: unknown };
      if (typeof at === "number" && Number.isFinite(at)) return at;
    } catch {
      // damaged
    }
    writeJsonPrivate(this.shownFile, { at: now }); // 3 days from here
    return now;
  }

  private async locked<T>(fn: () => Promise<T> | T): Promise<T> {
    const r = await withLock(this.lockFile, fn, LOCK_WAIT_MS);
    if (!r.ok) throw new Error("drafts are busy");
    return r.value;
  }

  /** False only when the file is truly missing; throws when that cannot be told. */
  private hasFile(): boolean {
    return statSync(this.file, { throwIfNoEntry: false }) !== undefined;
  }

  /** A file that is there but cannot be read now is not gone: this throws, so nothing is written over it. A damaged one is gone. */
  private readDoc(): Doc {
    let raw: string;
    try {
      raw = readFileSync(this.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw e;
    }
    try {
      const { owners } = JSON.parse(raw) as { owners?: Doc };
      return owners && typeof owners === "object" ? { ...owners } : {};
    } catch {
      return {};
    }
  }

  /** What cannot be opened (damaged, or another key) is gone: nothing in it may be sent. */
  private openPart(key: Buffer, doc: Doc, tag: string, owner: Owner): Change {
    try {
      const c = JSON.parse(open(key, doc[tag] ?? "", `${AAD}:${tag}`).toString("utf8")) as Change;
      const mine = (x: Owner): boolean => sameOwner(x, owner);
      return { ready: c.ready.filter(mine), waiting: c.waiting.filter(mine) };
    } catch {
      return { ready: [], waiting: [] };
    }
  }

  /** Whole or not at all; `last` runs when only the rename is left. */
  private write(doc: Doc, last: () => boolean = () => true): boolean {
    const next = `${this.file}.next`;
    writeJsonPrivate(next, { owners: doc });
    if (!last()) {
      rmSync(next, { force: true });
      return false;
    }
    renameSync(next, this.file);
    return true;
  }
}
