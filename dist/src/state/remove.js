import { rmSync } from "node:fs";
import { join } from "node:path";
const TRIES = 60;
const WAIT_MS = 30;
/** Removes a folder another process may still write in (ENOTEMPTY): tried again for up to about 2 s. Node's own `maxRetries` does not cover this in every Node version, so the loop is ours. */
export function removeDir(dir) {
    for (let n = 1;; n++) {
        try {
            rmSync(dir, { recursive: true, force: true });
            return;
        }
        catch (e) {
            if (n >= TRIES || !["ENOTEMPTY", "EBUSY", "EPERM"].includes(e.code ?? ""))
                throw e;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAIT_MS);
        }
    }
}
/**
 * Owl v3 (LLD 4c "Job ledger"): an account switch or a disconnect wipes the job ledger (`jobs/`) and the daily and past items
 * that wait for review (`review-waiting/`), as it wipes the queue. Nothing made for one account is ever sent for another.
 * LLD 4e: the past attempt numbers (`notes/past-attempt/`) go with the ended marks in `jobs/`.
 */
export function dropJobs(root) {
    removeDir(join(root, "jobs"));
    removeDir(join(root, "review-waiting"));
    removeDir(join(root, "notes", "past-attempt"));
}
