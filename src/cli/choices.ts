// `choices`: the choices page (LLD 4a), for when the question box does not work. The person's clicks are the only answer.
// Its address is never printed: Claude reads what is printed, and Claude never chooses.
import { existsSync } from "node:fs";
import { allChoices, choiceOf } from "../project/choices.js";
import { ChoicesPage, done, pageRows } from "../project/page.js";
import { openBrowser } from "../send/loopback.js";
import { servePage, type PageAnswer, type PageRequest } from "../send/page.js";
import { Box, endIfDisconnected, readState, saveOrder, wipeAsk } from "../state/store.js";
import { withLock } from "./lock.js";
import { NOT_DELETED, purge } from "./engine.js";
import type { Ctx } from "./ctx.js";
import type { Out } from "./commands.js";
import { cmd } from "../words/commands.js";

const NOT_SAVED = "Your choices could not all be saved. A project you unticked is off, or Owl is paused everywhere. Free some space and run the command again.";
const LOST = `Your choices could not all be saved, and a project you unticked may still be on. To stop Owl, type ${cmd("pause")}.`;

const SAID = {
  timeout: "The page closed without an answer. Nothing was changed.",
  no_browser: "No browser could be opened on this computer. Nothing was changed.",
  failed: "The page could not be opened. Nothing was changed.",
} as const;

/** False: nothing was saved, or not all that should go could be deleted. */
export async function choices(ctx: Ctx, out: Out, cwd: string, o: { timeoutMs?: number; openUrl?: (url: string) => unknown } = {}): Promise<boolean> {
  const { paths } = ctx;
  const box = Box.open(paths);
  if (!box) {
    out.line("There is nothing to choose yet: OnePeek has no yes to work insights for this device. The answer is on your OnePeek connector page.");
    return false;
  }
  const rows = pageRows(box, cwd);
  if (rows.length === 0) {
    out.line("There is no project to choose in this folder.");
    return false;
  }
  const page = new ChoicesPage(paths, rows, ctx.now, box.who);
  let problem: string | undefined;
  const answer = async (req: PageRequest, ownHost: string): Promise<PageAnswer> => {
    let a: PageAnswer;
    try {
      a = page.handle(req, ownHost);
    } catch {
      if (req.method !== "POST") throw new Error("the page could not be shown");
      const now = Box.open(paths);
      const on = readState(paths.stateFile).global === "on";
      const form = new URLSearchParams(req.body ?? "");
      problem = on && now && rows.some((r, i) => form.get(`p${i}`) !== "on" && choiceOf(now, r.key)?.included) ? LOST : NOT_SAVED;
      a = { status: 500, html: done(problem), done: true };
    }
    if (existsSync(paths.removingFile) || existsSync(paths.disconnectedFile) || !existsSync(paths.vaultFile)) wipeAsk(paths); // a disconnect ran meanwhile
    if (!a.done) return a;
    // the new choices count from here on; then what waits under a No goes
    if (!(await deleteOff(ctx, new Set(rows.map((r) => r.key))))) {
      problem = problem ? `${problem} ${NOT_DELETED}` : NOT_DELETED;
      a = { ...a, html: done(a.status === 200 ? `Saved. ${NOT_DELETED}` : problem) };
    }
    return a;
  };
  const end = await servePage(answer, `/${page.secret}`, { open: o.openUrl ?? openBrowser, ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}) });
  out.line(end !== "answered" ? SAID[end] : (problem ?? "Your project choices are saved."));
  return end === "answered" && problem === undefined;
}

/** Every project of the page that is off now, not only those changed: saving again deletes what an earlier run could not. */
async function deleteOff(ctx: Ctx, keys: ReadonlySet<string>): Promise<boolean> {
  try {
    const box = Box.open(ctx.paths);
    if (!box) return true; // signed out meanwhile: that deleted everything
    const off = allChoices(box).filter((c) => !c.included && keys.has(c.key));
    if (off.length === 0) return true;
    // without the lock: a busy helper can only delay it
    saveOrder(ctx.paths, { installId: box.who.installId, accountId: box.who.accountId, reason: "project_off", projects: off.map((c) => c.ref) });
    endIfDisconnected(ctx.paths);
    const r = await withLock(ctx.paths.lockFile, () => purge(ctx), 20_000);
    return r.ok && r.value;
  } catch {
    return false;
  }
}
