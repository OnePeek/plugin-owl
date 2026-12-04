// The background drain, started detached by the hook when a session starts, compacts or ends. Its only arguments
// are `--tool=<id>` (which install), `--finish-disconnect` (F15), `--session-start` (the helper heartbeats at once) and `--wipe-only` (paused or off: only wipe what 0.1.0 left, send nothing); it reads no input: it processes whatever the queue and the spool already hold (AIP-B1, AIP-H2.8). Silent on any failure.
import { isMain } from "../entry.js";
import { existsSync } from "node:fs";
import { defaultPaths } from "../paths.js";
import { migrate, wipeOldFiles } from "../state/migrate.js";
import { hasOldFiles } from "../state/old.js";
import { openCtx } from "./ctx.js";
import { withLock } from "./lock.js";
import { drain } from "./engine.js";
import { resumeDisconnect } from "./commands.js";
import { toolAdapter } from "../hook/enqueue.js";
import { openHelper, productionWiring, type HelperWiring } from "../helper/ctx.js";
import type { Ctx } from "./ctx.js";
import { DEFAULT_TOOL } from "../adapters/types.js";
import { Box } from "../state/store.js";
import { allChoices, unsentChoices } from "../project/choices.js";

async function main(): Promise<void> {
  if (process.env["ONEPEEK_WORKLOG_INTERNAL"] === "1") return;
  const adapter = toolAdapter(process.argv.slice(2));
  if (!adapter) return;
  const paths = defaultPaths(adapter.id);
  if (!adapter.on) return;
  // F15: a disconnect that could not reach the server is finished at the next start, before anything else
  if (process.argv.includes("--finish-disconnect")) return void (await resumeDisconnect({ tool: adapter.id, paths }, () => openCtx({ tool: adapter.id })));
  if (!existsSync(paths.vaultFile)) {
    // never connected: no key store is touched; only what 0.1.0 left here is wiped
    if (hasOldFiles(paths)) await withLock(paths.lockFile, () => wipeOldFiles(paths));
    return;
  }
  // looked at again under the lock: an `uninstall` in between would make openCtx mint a new key
  const r = await withLock(paths.lockFile, async () => {
    const ctx = existsSync(paths.vaultFile) ? await openCtx({ tool: adapter.id }) : undefined;
    if (ctx) migrate(paths, ctx.spool);
    return ctx;
  }, 120_000);
  if (!r.ok || !r.value || process.argv.includes("--wipe-only")) return;
  await drainWithHelper(r.value, { helper: adapter.id === DEFAULT_TOOL, sessionStart: process.argv.includes("--session-start") });
}

/** The `rev` of every project Yes the server has stored (its `project_choice` was sent and answered). */
export function storedYes(ctx: Ctx): Set<string> {
  const box = Box.open(ctx.paths);
  if (!box || box.who.installId !== ctx.vault().install?.install_id) return new Set();
  const unsent = new Set(unsentChoices(box).map((c) => c.rev));
  return new Set(allChoices(box).filter((c) => c.included && c.answered && !unsent.has(c.rev)).map((c) => c.rev));
}

/**
 * The helper's pass first (heartbeat, coverage, due daily and past runs, their sends; LLD 4c), then the hourly sends and
 * retries. Only Claude Code has the helper; a pass that fails never stops the hourly sends.
 * LLD 4d: when these sends store a project Yes, the helper passes again at once as at session start: the heartbeat goes
 * again, coverage now lists the project, and its past job is made and run now (within the caps, R6), not at the next session.
 */
export async function drainWithHelper(ctx: Ctx, o: { helper: boolean; sessionStart: boolean }, wiring: (ctx: Ctx) => HelperWiring | undefined = productionWiring, sleep?: (ms: number) => Promise<void>): Promise<void> {
  const w = o.helper ? wiring(ctx) : undefined;
  const before = w ? storedYes(ctx) : new Set<string>();
  if (w) await openHelper(ctx, w).pass({ sessionStart: o.sessionStart }).catch(() => undefined);
  await drain(ctx, sleep);
  if (!w || ![...storedYes(ctx)].some((rev) => !before.has(rev))) return;
  await openHelper(ctx, w).pass({ sessionStart: true }).catch(() => undefined);
}

if (isMain(import.meta.url)) {
  main().catch(() => undefined);
}
