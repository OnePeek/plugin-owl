// One helper per machine (LLD section 4c, F7). The lock file holds the owner's pid and start time and is made atomically
// WITH that content (temp file, then a hard link that fails when the lock exists). A second helper does not wait: it
// leaves at once, as the first one does the work. The lock is stale when its pid is dead or it was not touched for
// HELPER.lockStaleMs; the owner touches it between steps. A stale lock is broken under a short breaker file and checked
// again under it, so two helpers cannot both break one lock (one of them live).
import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HELPER } from "../config.js";
export const realAlive = (pid) => {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (e) {
        return e.code === "EPERM";
    }
};
const BREAKER_STALE_MS = 10_000;
function createWith(file, body) {
    const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    try {
        writeFileSync(tmp, body, { mode: 0o600 });
        linkSync(tmp, file);
        return true;
    }
    catch {
        return false;
    }
    finally {
        rmSync(tmp, { force: true });
    }
}
function owner(file) {
    try {
        const o = JSON.parse(readFileSync(file, "utf8"));
        return typeof o.pid === "number" && typeof o.token === "string" && typeof o.started_at === "string" ? o : undefined;
    }
    catch {
        return undefined;
    }
}
export class HelperLock {
    file;
    me;
    constructor(file, me) {
        this.file = file;
        this.me = me;
    }
    static fileIn(helperDir) {
        return join(helperDir, "helper.lock");
    }
    /** Stale: unreadable, its pid dead, or untouched for `staleMs`. A missing lock is not stale. */
    static isStale(file, now = Date.now(), alive = realAlive, staleMs = HELPER.lockStaleMs) {
        let mtime;
        try {
            mtime = statSync(file).mtimeMs;
        }
        catch {
            return false;
        }
        const o = owner(file);
        return !o || now - mtime > staleMs || !alive(o.pid);
    }
    /** The lock, or undefined when a live helper holds it. */
    static take(file, opts = {}) {
        const now = opts.now ?? Date.now();
        const alive = opts.alive ?? realAlive;
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        const me = { pid: opts.pid ?? process.pid, started_at: new Date(now).toISOString(), token: randomBytes(8).toString("hex") };
        for (let tries = 0; tries < 2; tries++) {
            if (createWith(file, JSON.stringify(me)))
                return new HelperLock(file, me);
            if (!HelperLock.breakStale(file, now, alive))
                return undefined;
        }
        return undefined;
    }
    static breakStale(file, now, alive) {
        const br = `${file}.break`;
        try {
            if (Date.now() - statSync(br).mtimeMs > BREAKER_STALE_MS)
                rmSync(br, { force: true });
        }
        catch {
            // no breaker
        }
        const mine = randomBytes(6).toString("hex");
        if (!createWith(br, mine))
            return false;
        try {
            if (!HelperLock.isStale(file, now, alive))
                return false;
            rmSync(file, { force: true });
            return true;
        }
        finally {
            try {
                if (readFileSync(br, "utf8") === mine)
                    rmSync(br, { force: true });
            }
            catch {
                // gone already
            }
        }
    }
    /** Still mine? (A helper paused past the stale time may have lost it.) */
    held() {
        return owner(this.file)?.token === this.me.token;
    }
    /** Keeps the lock fresh between long steps; false when it is no longer mine (then the helper stops). */
    touch(now = new Date()) {
        if (!this.held())
            return false;
        utimesSync(this.file, now, now);
        return true;
    }
    release() {
        if (this.held())
            rmSync(this.file, { force: true });
    }
}
