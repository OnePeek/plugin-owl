// The background drain, started detached by the hook when a session starts, compacts or ends. Its only argument is
// `--tool=<id>` (which install to drain); it reads no input: it processes whatever the queue and the spool already hold (AIP-B1, AIP-H2.8). Silent on any failure.
import { isMain } from "../entry.js";
import { existsSync } from "node:fs";
import { defaultPaths } from "../paths.js";
import { openCtx } from "./ctx.js";
import { withLock } from "./lock.js";
import { drain } from "./engine.js";
import { toolAdapter } from "../hook/enqueue.js";
async function main() {
    if (process.env["ONEPEEK_WORKLOG_INTERNAL"] === "1")
        return;
    const adapter = toolAdapter(process.argv.slice(2));
    if (!adapter)
        return;
    const paths = defaultPaths(adapter.id);
    if (!existsSync(paths.vaultFile))
        return; // never connected: nothing to build, and no key store is touched
    // looked at again under the lock: an `uninstall` in between would make openCtx mint a new key
    const r = await withLock(paths.lockFile, () => (existsSync(paths.vaultFile) ? openCtx({ tool: adapter.id }) : undefined), 120_000);
    if (r.ok && r.value)
        await drain(r.value);
}
if (isMain(import.meta.url)) {
    main().catch(() => undefined);
}
