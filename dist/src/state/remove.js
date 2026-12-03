import { rmSync } from "node:fs";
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
