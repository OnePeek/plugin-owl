// The program `.mcp.json` starts: the local save tool.
import { isMain } from "../entry.js";
import { saveInsight } from "../insight/save.js";
import { serve } from "./server.js";
import { reply } from "./tool.js";
import { saveDeps, startHelper } from "./wire.js";

if (isMain(import.meta.url)) {
  process.stdout.on("error", () => process.exit(0)); // the tool stopped reading
  const deps = saveDeps(undefined, undefined, undefined, () => startHelper());
  serve(process.stdin, process.stdout, async (args) => reply(await saveInsight(deps, args))).then(
    () => process.stdout.end(() => process.exit(0)),
    () => process.exit(0),
  );
}
