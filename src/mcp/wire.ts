// Joins the save tool to the rest of the plug-in: the token list, the choices, the key and who is signed in. It opens the key
// only after sign-in and never makes one.
import { join } from "node:path";
import { learnNames, readBlocklist } from "../clean/learned.js";
import { NO_V3_NAMES } from "../clean/v3.js";
import { peekToken, quiet, takeToken } from "../ask/token.js";
import { Drafts } from "../insight/drafts.js";
import type { SaveDeps } from "../insight/save.js";
import { readMasterKey } from "../keystore/os.js";
import { defaultPaths, type Paths } from "../paths.js";
import { allChoices, offNames, projectAllowed, yesOf } from "../project/choices.js";
import { Box } from "../state/store.js";

export function saveDeps(paths: Paths = defaultPaths(), now: () => number = Date.now, key: () => Promise<Buffer> = () => readMasterKey(paths.root)): SaveDeps {
  return {
    drafts: new Drafts(join(paths.root, "insight"), key),
    peekToken: (t, at) => peekToken(t, at, paths),
    takeToken: (t, at) => takeToken(t, at, paths),
    now,
    owner: async () => {
      const who = quiet(paths) ? undefined : Box.open(paths)?.who;
      return who ? { installId: who.installId, accountId: who.accountId } : null;
    },
    project: async (projectId) => {
      const box = quiet(paths) ? undefined : Box.open(paths);
      const c = box && allChoices(box).find((x) => x.ref === projectId);
      const off = box && offNames(box);
      if (!box || !c || !off || !projectAllowed(box, c)) return { allowed: false, names: NO_V3_NAMES };
      return { allowed: true, yes: yesOf(c), names: { ...(await learnNames(c.path, readBlocklist(join(paths.policyDir, "blocklist.json")))), off } };
    },
  };
}
