// Checked answers on this computer: the ready ones (for the helper to sign and send at once) and the flagged items that
// wait for the person's answer in the one review box of their save. One file with a sealed part per owner, written whole under one lock. Every entry belongs to one install of one account; an entry of any
// other is never given out, and the next save that checked who is signed in deletes it. The lock is our own: the helper's may be held during a slow send.
import { createHash, hkdfSync, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { screenV3, type V3Names } from "../clean/v3.js";
import { withLock } from "../cli/lock.js";
import { open, seal } from "../keystore/crypto.js";
import { boundTo, writeJsonPrivate } from "../state/store.js";
import { sameOwner, type Answered, type Owner, type ReadyDraft, type Settled, type WaitingItem, type WithheldSource } from "./types.js";

export type DeleteReason = "consent_off" | "project_off" | "paused" | "off" | "revoked" | "disconnected" | "other_account";
export interface Change {
  ready: ReadyDraft[];
  waiting: WaitingItem[];
}
/** What waits on this computer stays small. Ready list full: a new answer is refused. */
export const MAX_READY = 200;

type About = Omit<WaitingItem, "topic" | "text" | "shownAt" | "id">;

/** One content-free record of `count` items held back (contract: 1 to 12 each), or none. */
export function withheld(about: About, source: WithheldSource, count: number, now: number): ReadyDraft[] {
  const out: ReadyDraft[] = [];
  for (let left = count; left > 0; left -= 12) out.push({ ...about, id: randomUUID(), createdAt: now, items: [], skills: [], commitIds: [], withheld: { source, count: Math.min(12, left) } });
  return out;
}
/** Sealed lists by owner tag, so one owner's work can be deleted without the key. */
type Doc = Record<string, string>;
/** The install id in it is random, so the account cannot be guessed from a tag. */
const tagOf = (o: Owner): string => createHash("sha256").update(JSON.stringify([o.installId, o.accountId])).digest("hex").slice(0, 32);
const AAD = "owl-drafts";
const LOCK_WAIT_MS = 10_000;

export class Drafts {
  private readonly file: string;
  private readonly lockFile: string;

  /** `key`: the master key, opened only when the file is read or written. */
  constructor(
    readonly dir: string,
    private readonly key: () => Promise<Buffer>,
  ) {
    this.file = join(dir, "drafts.enc");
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
   * The flagged items of one save (`ids`), to show the person now, word for word (decision 621). `settle`, under the lock:
   * null when no box may be offered now. `last` puts the batch in place with the marks; a no from it leaves all as it was.
   */
  async offerOwn(owner: Owner, ids: string[], now: number, allowed: (item: WaitingItem) => boolean, settle: () => Promise<Settled | null> = async () => ({ undrawn: [], last: () => true })): Promise<WaitingItem[]> {
    if (ids.length === 0 || !this.hasFile()) return [];
    const shown = await this.change(owner, async (c, _others, onCommit) => {
      const settled = await settle();
      if (!settled) return [];
      const bound = boundTo({ root: dirname(this.dir) });
      const current = (w: WaitingItem): boolean => !bound || w.consentVersion === undefined || w.consentVersion === bound.consentVersion;
      const show = c.waiting.filter((w) => ids.includes(w.id) && w.shownAt === undefined && current(w) && allowed(w));
      onCommit(() => settled.last(show));
      for (const w of show) w.shownAt = now;
      return show.map((w) => ({ ...w }));
    });
    return shown ?? [];
  }

  /**
   * The person's own answers to a box, at once. A Yes goes through the filter again and is sent with `asked: true`; a No is
   * one content-free `withheld` record (source `review`), and a Yes the filter refuses one with source `filter`.
   * `gone`: none of them is still waiting. `full`: nothing is changed, and the box may be answered again.
   */
  async settle(owner: Owner, answers: { id: string; yes: boolean }[], now: number, names: V3Names): Promise<Answered> {
    const done = await this.change(owner, (c): Answered => {
      const mine = c.waiting.filter((w) => w.shownAt !== undefined && answers.some((a) => a.id === w.id));
      if (mine.length === 0) return "gone";
      if (c.ready.length + 3 * new Set(mine.map((w) => w.projectId)).size > MAX_READY) return "full";
      c.waiting = c.waiting.filter((w) => !mine.includes(w));
      for (const pid of new Set(mine.map((w) => w.projectId))) {
        const of = mine.filter((w) => w.projectId === pid);
        const yes = of.filter((w) => answers.find((a) => a.id === w.id)?.yes === true);
        const sent = yes.filter((w) => screenV3(w.text, names) === null);
        const { topic: _t, text: _x, shownAt: _s, id: _i, ...asked } = of[0]!;
        // the Yes was for these texts only, so no skills and no commit ids go with them
        if (sent.length > 0) c.ready.push({ ...asked, id: randomUUID(), createdAt: now, items: sent.map(({ topic, text }) => ({ topic, text, asked: true })), skills: [], commitIds: [] });
        c.ready.push(...withheld(asked, "filter", yes.length - sent.length, now), ...withheld(asked, "review", of.length - yes.length, now));
      }
      return "sent";
    });
    return done ?? "gone";
  }

  /** Flagged items whose box is over (`over`): never answered, so each counts as a No (decision 621). */
  async expire(owner: Owner, over: (w: WaitingItem) => boolean, now: number): Promise<void> {
    if (!this.hasFile()) return;
    await this.change(owner, (c) => {
      const gone = c.waiting.filter(over);
      if (gone.length === 0) return;
      c.waiting = c.waiting.filter((w) => !gone.includes(w));
      for (const k of new Set(gone.map((w) => `${w.projectId} ${w.sessionId}`))) {
        const of = gone.filter((w) => `${w.projectId} ${w.sessionId}` === k);
        const { topic: _t, text: _x, shownAt: _s, id: _i, ...asked } = of[0]!;
        c.ready.push(...withheld(asked, "review", of.length, now));
      }
    });
  }

  /**
   * Deletes all that waits for this owner, or one project's. Call it AFTER the new choice is written: a save that is running
   * either ends first and is deleted here, or sees the new choice. A late call of an old helper never reaches another owner's
   * work. Deleting everything needs no key. Throws when it cannot be done now: the caller must say so or try again.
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
