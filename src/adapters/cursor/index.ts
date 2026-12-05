// Cursor: off until it has a proven way to ask in the open chat (AIP-J7). Only where its hook entry would be is kept, so that
// a disconnect still finds and removes what an older build wrote there.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { flatLists } from "../hookfiles.js";
import type { Adapter } from "../types.js";

export const cursor: Adapter = {
  id: "cursor",
  on: false,
  hookInput: () => undefined,
  defaultHome: (env) => join(env["HOME"] || env["USERPROFILE"] || "", ".cursor"),
  hookFile: {
    path: (toolHome) => join(toolHome, "hooks.json"),
    installed: (toolHome) => existsSync(toolHome),
    ...flatLists(["sessionStart", "stop", "preCompact", "sessionEnd"], (cmd) => ({ command: cmd.sh, timeout: 5 })),
  },
};
