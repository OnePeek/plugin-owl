// The program `.mcp.json` starts: the local save tool and the review tool.
import { isMain } from "../entry.js";
import { saveInsight } from "../insight/save.js";
import { serve } from "./server.js";
import { reviewDeps, saveDeps, startHelper } from "./wire.js";
import { REVIEW_TOOL, reviewWaiting } from "./review.js";
import { reply, TOOL } from "./tool.js";

if (isMain(import.meta.url)) {
  process.stdout.on("error", () => process.exit(0)); // the tool stopped reading
  const deps = saveDeps(undefined, undefined, undefined, () => startHelper());
  const review = reviewDeps();
  const tools = [
    { def: TOOL, call: async (args: unknown) => reply(await saveInsight(deps, args)) },
    { def: REVIEW_TOOL, call: (args: unknown) => reviewWaiting(review, args) },
  ];
  serve(process.stdin, process.stdout, tools).then(
    () => process.stdout.end(() => process.exit(0)),
    () => process.exit(0),
  );
}
