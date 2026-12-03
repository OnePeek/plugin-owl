// Joins the save tool to the rest of the plug-in. Until the token list (src/ask/token.ts) and the choices (src/project) are
// joined here, nobody counts as signed in and no token is valid, so the tool saves nothing and writes nothing.
import { join } from "node:path";
import { NO_V3_NAMES } from "../clean/v3.js";
import { Drafts } from "../insight/drafts.js";
import type { SaveDeps } from "../insight/save.js";
import { defaultPaths } from "../paths.js";

export function saveDeps(): SaveDeps {
  return {
    drafts: new Drafts(join(defaultPaths().root, "insight"), () => Promise.reject(new Error("not joined"))),
    takeToken: () => null,
    now: Date.now,
    owner: async () => null,
    project: async () => ({ allowed: false, names: NO_V3_NAMES }),
  };
}
