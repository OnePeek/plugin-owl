// The background drain, started detached by the hook when a session starts, compacts or ends. Its only argument is
// `--tool=<id>` (which install to drain); it reads no input: it processes whatever the queue and the spool already hold (AIP-B1, AIP-H2.8). Silent on any failure.
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { defaultPaths } from "../paths.js";
import { openCtx } from "./ctx.js";
import { drain } from "./engine.js";
import { toolAdapter } from "../hook/enqueue.js";

async function main(): Promise<void> {
  if (process.env["ONEPEEK_WORKLOG_INTERNAL"] === "1") return;
  const adapter = toolAdapter(process.argv.slice(2));
  if (!adapter) return;
  if (!existsSync(defaultPaths(adapter.id).vaultFile)) return; // never connected: nothing to build, and no key store is touched
  await drain(await openCtx({ tool: adapter.id }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(() => undefined);
}
