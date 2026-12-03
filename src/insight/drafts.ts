// Checked answers on this computer: the ready ones (for the helper to sign and send) and the ones that wait for the person's
// own yes. One sealed file, written whole under one lock. Every entry belongs to one install of one account; an entry of any
// other is never given out, and the next save that checked who is signed in deletes it. The lock is our own: the helper's may be held during a slow send.
import { hkdfSync, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { screenV3, type V3Names } from "../clean/v3.js";
import { withLock } from "../cli/lock.js";
import { open, seal } from "../keystore/crypto.js";
import { readJson, writeJsonPrivate } from "../state/store.js";
import { sameOwner, type Owner, type ReadyDraft, type WaitingItem } from "./types.js";

/** A waiting item is shown at most every 3 days, for the whole computer. */
export const ASK_EVERY_MS = 3 * 24 * 3_600_000;
export type DeleteReason = "consent_off" | "project_off" | "paused" | "off" | "revoked" | "disconnected" | "other_account";
export interface Change {
  ready: ReadyDraft[];
  waiting: WaitingItem[];
}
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
   * one that still holds an old owner would delete the new account's work.
   */
  async change<T>(owner: Owner, fn: (c: Change, dropOthers: () => void) => Promise<T> | T): Promise<T> {
    return this.locked(async () => {
      const key = Buffer.from(hkdfSync("sha256", await this.key(), "", AAD, 32));
      const all = this.read(key);
      const mine = (x: Owner): boolean => sameOwner(x, owner);
      const c: Change = { ready: all.ready.filter(mine), waiting: all.waiting.filter(mine) };
      let others: Change = { ready: all.ready.filter((d) => !mine(d)), waiting: all.waiting.filter((w) => !mine(w)) };
      const whole = (): Change => ({ ready: [...others.ready, ...c.ready], waiting: [...others.waiting, ...c.waiting] });
      const before = JSON.stringify(whole());
      const value = await fn(c, () => (others = { ready: [], waiting: [] }));
      const after = whole();
      if (JSON.stringify(after) !== before) this.write(key, after);
      return value;
    });
  }

  /** The drafts that are ready to sign. Read one, put it in the spool under its id, then `remove` it: a crash between repeats the id. */
  async list(owner: Owner): Promise<ReadyDraft[]> {
    return this.hasFile() ? this.change(owner, (c) => c.ready) : [];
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
   * days. Items shown before and not answered are deleted: no answer is no.
   */
  async claimWaiting(owner: Owner, now: number, max: number, allowed: (projectId: string) => boolean): Promise<WaitingItem[]> {
    if (!this.hasFile()) return [];
    return this.change(owner, (c) => {
      const last = readJson<{ at?: number }>(this.shownFile, {}).at;
      if (last !== undefined && last > now) writeJsonPrivate(this.shownFile, { at: now }); // the clock was wrong: wait 3 days from here
      if (last !== undefined && now - last < ASK_EVERY_MS) return [];
      c.waiting = c.waiting.filter((w) => w.shownAt === undefined);
      const show = c.waiting.filter((w) => allowed(w.projectId)).slice(0, max);
      if (show.length === 0) return [];
      writeJsonPrivate(this.shownFile, { at: now }); // before anyone sees it: a crash here shows too little, never too much
      for (const w of show) w.shownAt = now;
      return show.map((w) => ({ ...w }));
    });
  }

  /** The person's own answer to an item they were shown. True if it was taken. A yes goes through the filter again. */
  async answer(owner: Owner, id: string, yes: boolean, now: number, names: V3Names): Promise<boolean> {
    return this.change(owner, (c) => {
      const at = c.waiting.findIndex((w) => w.id === id && w.shownAt !== undefined);
      if (at < 0) return false;
      const { topic, text, shownAt: _shown, ...asked } = c.waiting.splice(at, 1)[0]!;
      if (!yes) return true;
      if (screenV3(text, names) !== null) return false;
      // the yes was for this text only, so no skills and no commit ids go with it
      c.ready.push({ ...asked, id: randomUUID(), createdAt: now, items: [{ topic, text, asked: true }], skills: [], commitIds: [] });
      return true;
    });
  }

  /**
   * Deletes all that waits, or one project's. Call it AFTER the new choice is written: a save that is running either ends
   * first and is deleted here, or sees the new choice. Deleting everything needs no key. The time of the last question stays,
   * so turning things off and on never asks sooner.
   */
  async deleteAll(reason: DeleteReason, projectId?: string): Promise<void> {
    if (!existsSync(this.dir)) return;
    if (reason === "project_off" && projectId !== undefined) {
      try {
        const key = Buffer.from(hkdfSync("sha256", await this.key(), "", AAD, 32));
        await this.locked(() => {
          const all = this.read(key);
          const other = (x: { projectId: string }): boolean => x.projectId !== projectId;
          this.write(key, { ready: all.ready.filter(other), waiting: all.waiting.filter(other) });
        });
        return;
      } catch {
        // cannot tell which are the project's: all go
      }
    }
    await this.locked(() => {
      for (const f of readdirSync(this.dir)) if (f.startsWith("drafts.enc")) rmSync(join(this.dir, f), { force: true });
    });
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

  /**
   * What cannot be opened (damaged, or another key) is gone: nothing in it may be sent. A file that is there but cannot be
   * read now is not gone: this throws, so nothing is written over it.
   */
  private read(key: Buffer): Change {
    let raw: string;
    try {
      raw = readFileSync(this.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { ready: [], waiting: [] };
      throw e;
    }
    try {
      const { v } = JSON.parse(raw) as { v: string };
      return JSON.parse(open(key, v, AAD).toString("utf8")) as Change;
    } catch {
      return { ready: [], waiting: [] };
    }
  }

  private write(key: Buffer, c: Change): void {
    writeJsonPrivate(this.file, { v: seal(key, Buffer.from(JSON.stringify(c)), AAD) });
  }
}
