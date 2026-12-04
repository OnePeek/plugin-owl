// One real background helper process for the parallel tests: open the device state, add a draft, then send at a later clock.
// argv: <worklog root> <claude config dir> <api base> <ingest time ms> <send time ms>
import { addDrafts } from "./draft.js";
import { fileURLToPath } from "node:url";
import { openCtx } from "../../src/cli/ctx.js";
import { send } from "../../src/cli/engine.js";
import { pathsFor } from "../../src/paths.js";
import { NO_OS_STORE } from "./env.js";

async function main(): Promise<void> {
  const [root, cfg, base, ingestAt, sendAt] = process.argv.slice(2) as [string, string, string, string, string];
  const clock = { now: Number(ingestAt) };
  const ctx = await openCtx({ paths: pathsFor(root), now: () => clock.now, toolHome: cfg, info: { env: "prod", apiBase: base, webBase: "https://web.test.onepeek", pluginVersion: "0.2.0" }, ...NO_OS_STORE });
  await addDrafts(ctx, [String(process.pid)]);
  clock.now = Number(sendAt);
  process.stdout.write(JSON.stringify({ send: await send(ctx) }) + "\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) void main();
