// The program `.mcp.json` starts: the local save tool, the review tool and the read-only status tool (LLD 4d).
import { isMain } from "../entry.js";
import { saveInsight } from "../insight/save.js";
import { serve } from "./server.js";
import { reviewDeps, saveDeps, startHelper } from "./wire.js";
import { REVIEW_TOOL, reviewWaiting } from "./review.js";
import { defaultPaths } from "../paths.js";
import { Box } from "../state/store.js";
import { ReviewWaitingStore } from "../helper/review.js";
import { reply, TOOL } from "./tool.js";
import { owlStatus, STATUS_TOOL } from "./status.js";

if (isMain(import.meta.url)) {
  process.stdout.on("error", () => process.exit(0)); // the tool stopped reading
  const deps = saveDeps(undefined, undefined, undefined, () => startHelper());
  const paths = defaultPaths();
  const box = Box.open(paths);
  const review = reviewDeps(paths, box ? new ReviewWaitingStore(box, paths) : undefined);
  const tools = [
    { def: TOOL, call: async (args: unknown) => reply(await saveInsight(deps, args)) },
    { def: REVIEW_TOOL, call: (args: unknown) => reviewWaiting(review, args) },
    { def: STATUS_TOOL, call: async () => ({ text: owlStatus({ paths, projectDir: process.env["CLAUDE_PROJECT_DIR"] || process.cwd(), now: Date.now() }), isError: false }) },
  ];
  serve(process.stdin, process.stdout, tools).then(
    () => process.stdout.end(() => process.exit(0)),
    () => process.exit(0),
  );
}
