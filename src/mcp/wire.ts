// Joins the save tool to the rest of the plug-in: the token list, the choices, the key and who is signed in. It opens the key
// only after sign-in and never makes one.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_TOOL } from "../adapters/types.js";
import { DRAIN_ENV, pickEnv } from "../state/env.js";
import { learnNames, readBlocklist, readOriginNames } from "../clean/learned.js";
import { NO_V3_NAMES, screenV3 } from "../clean/v3.js";
import { holds, itemQuestion, lastBatch, openBatch, showable, type Ground } from "../ask/items.js";
import { chatAllowed } from "../ask/session.js";
import { peekToken, quiet, takeToken } from "../ask/token.js";
import { Drafts } from "../insight/drafts.js";
import type { SaveDeps } from "../insight/save.js";
import { keyAccount, readMasterKey } from "../keystore/os.js";
import { defaultPaths, type Paths } from "../paths.js";
import { allChoices, offNames, projectAllowed, yesOf } from "../project/choices.js";
import { Box, epoch } from "../state/store.js";
import { noteSaved } from "../ask/line.js";
import { NO_WAITING_STORE, type WaitingReviewStore } from "../ask/waiting.js";
import type { ReviewDeps } from "./review.js";

/** The background helper, detached with only its own environment: it signs and sends what is ready (decision 621). */
export function startHelper(script = fileURLToPath(new URL("../cli/drain.js", import.meta.url))): void {
  try {
    const child = spawn(process.execPath, [script, `--tool=${DEFAULT_TOOL}`], { detached: true, stdio: "ignore", env: pickEnv(DRAIN_ENV), windowsHide: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // the next hook starts it
  }
}

/** The same key entry the helper opens (`keyAccount`), so the save tool and the sender seal with one key. */
export function saveDeps(paths: Paths = defaultPaths(), now: () => number = Date.now, key: () => Promise<Buffer> = () => readMasterKey(paths.root, undefined, undefined, keyAccount(DEFAULT_TOOL)), kick: () => void = () => undefined): SaveDeps {
  const drafts = new Drafts(join(paths.root, "insight"), key);
  const deps: SaveDeps = {
    drafts,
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
      return { allowed: true, yes: yesOf(c), names: { ...(await learnNames(c.path, readBlocklist(join(paths.policyDir, "blocklist.json")), readOriginNames(box, c.key))), off } };
    },
    offer: async (ticket, ids) => {
      const at = epoch(paths.root); // before the checks: a pause or an off after them voids the batch
      const time = now();
      const who = { installId: ticket.installId, accountId: ticket.accountId };
      let names = NO_V3_NAMES;
      let yes: string | undefined;
      const seen = new Set<string>();
      const show = await drafts.offerOwn(
        who,
        ids,
        time,
        (w) => {
          if (w.projectId !== ticket.projectId || w.yes !== yes || seen.has(w.text) || !showable(w.text) || screenV3(w.text, names) !== null) return false;
          seen.add(w.text);
          return true;
        },
        async () => {
          const p = await deps.project(ticket.projectId);
          const box = quiet(paths) ? undefined : Box.open(paths);
          const c = box && allChoices(box).find((x) => x.ref === ticket.projectId);
          if (!box || !c || !p.allowed || p.yes === undefined) return null;
          const ground: Ground = { ...who, consentVersion: ticket.consentVersion ?? "", key: c.key, yes: p.yes, epoch: at };
          const free = (): boolean => !quiet(paths) && holds(box, ground) && chatAllowed(box, ticket.sessionId);
          const { busy, undrawn } = lastBatch(box);
          if (busy || !free()) return null;
          names = { ...p.names, off: [...p.names.off, ...(ticket.offNames ?? [])] };
          yes = p.yes;
          return { undrawn, last: (items) => free() && openBatch(box, ticket.sessionId, ground, items, time) };
        },
      );
      return show.map((w) => itemQuestion(w.text));
    },
    kick,
    noteSaved: (ticket) => {
      try {
        const box = Box.open(paths);
        const c = box && ticket.window ? allChoices(box).find((x) => x.ref === ticket.projectId) : undefined;
        if (box && c) noteSaved(box, ticket.sessionId, c.name);
      } catch {
        // the line is a courtesy: the answer is kept
      }
    },
  };
  return deps;
}

/** The review tool's needs. `store`: P1's encrypted waiting store (state `waiting_review`). */
export function reviewDeps(paths: Paths = defaultPaths(), store: WaitingReviewStore = NO_WAITING_STORE, now: () => number = Date.now): ReviewDeps {
  return {
    paths,
    store,
    now,
    names: async (projectRef) => {
      const box = quiet(paths) ? undefined : Box.open(paths);
      const c = box && allChoices(box).find((x) => x.ref === projectRef);
      const off = box && offNames(box);
      if (!box || !c || !off || !projectAllowed(box, c)) return null;
      return { ...(await learnNames(c.path, readBlocklist(join(paths.policyDir, "blocklist.json")), readOriginNames(box, c.key))), off };
    },
  };
}
