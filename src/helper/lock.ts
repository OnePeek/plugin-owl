// One helper per machine (LLD section 4c, F7). The lock file holds the owner's pid and start time and is made atomically
// WITH that content (temp file, then a hard link that fails when the lock exists). A second helper does not wait: it
// leaves at once, as the first one does the work. The lock is stale when its pid is dead or it was not touched for
// HELPER.lockStaleMs; the owner touches it between steps. A stale lock is broken under a short breaker file and checked
// again under it, so two helpers cannot both break one lock (one of them live).
import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HELPER } from "../config.js";

export interface LockOwner {
  pid: number;
  started_at: string;
  token: string;
}

/** Is a pid alive? Injectable for tests. */
export type Alive = (pid: number) => boolean;
export const realAlive: Alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

const BREAKER_STALE_MS = 10_000;

function createWith(file: string, body: string): boolean {
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, body, { mode: 0o600 });
    linkSync(tmp, file);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(tmp, { force: true });
  }
}

function owner(file: string): LockOwner | undefined {
  try {
    const o = JSON.parse(readFileSync(file, "utf8")) as Partial<LockOwner>;
    return typeof o.pid === "number" && typeof o.token === "string" && typeof o.started_at === "string" ? (o as LockOwner) : undefined;
  } catch {
    return undefined;
  }
}

export class HelperLock {
  private constructor(readonly file: string, readonly me: LockOwner) {}

  static fileIn(helperDir: string): string {
    return join(helperDir, "helper.lock");
  }

  /** Stale: unreadable, its pid dead, or untouched for `staleMs`. A missing lock is not stale. */
  static isStale(file: string, now = Date.now(), alive: Alive = realAlive, staleMs: number = HELPER.lockStaleMs): boolean {
    let mtime: number;
    try {
      mtime = statSync(file).mtimeMs;
    } catch {
      return false;
    }
    const o = owner(file);
    return !o || now - mtime > staleMs || !alive(o.pid);
  }

  /** The lock, or undefined when a live helper holds it. */
  static take(file: string, opts: { now?: number; alive?: Alive; pid?: number } = {}): HelperLock | undefined {
    const now = opts.now ?? Date.now();
    const alive = opts.alive ?? realAlive;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const me: LockOwner = { pid: opts.pid ?? process.pid, started_at: new Date(now).toISOString(), token: randomBytes(8).toString("hex") };
    for (let tries = 0; tries < 2; tries++) {
      if (createWith(file, JSON.stringify(me))) return new HelperLock(file, me);
      if (!HelperLock.breakStale(file, now, alive)) return undefined;
    }
    return undefined;
  }

  private static breakStale(file: string, now: number, alive: Alive): boolean {
    const br = `${file}.break`;
    try {
      if (Date.now() - statSync(br).mtimeMs > BREAKER_STALE_MS) rmSync(br, { force: true });
    } catch {
      // no breaker
    }
    const mine = randomBytes(6).toString("hex");
    if (!createWith(br, mine)) return false;
    try {
      if (!HelperLock.isStale(file, now, alive)) return false;
      rmSync(file, { force: true });
      return true;
    } finally {
      try {
        if (readFileSync(br, "utf8") === mine) rmSync(br, { force: true });
      } catch {
        // gone already
      }
    }
  }

  /** Still mine? (A helper paused past the stale time may have lost it.) */
  held(): boolean {
    return owner(this.file)?.token === this.me.token;
  }

  /** Keeps the lock fresh between long steps; false when it is no longer mine (then the helper stops). */
  touch(now = new Date()): boolean {
    if (!this.held()) return false;
    utimesSync(this.file, now, now);
    return true;
  }

  release(): void {
    if (this.held()) rmSync(this.file, { force: true });
  }
}
