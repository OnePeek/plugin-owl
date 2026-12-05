// Antigravity: off until it has a proven way to ask in the open chat (AIP-J7). Only where its hook entry would be is kept, so that
// a disconnect still finds and removes what an older build wrote there.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { namedGroup } from "../hookfiles.js";
import type { Adapter } from "../types.js";

export const antigravity: Adapter = {
  id: "antigravity",
  on: false,
  hookInput: () => undefined,
  defaultHome: (env) => join(env["HOME"] || env["USERPROFILE"] || "", ".gemini"),
  hookFile: {
    path: (toolHome) => join(toolHome, "config", "hooks.json"),
    installed: (toolHome) => ["antigravity-cli", "antigravity", "antigravity-ide"].some((app) => existsSync(join(toolHome, app))),
    ...namedGroup("onepeek-owl", { SessionStart: 5, Stop: 5 }),
  },
};
