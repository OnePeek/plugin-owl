// Deleting what waits on this computer (LLD §7): pause, off, project off, a new connect and disconnect. Called after the new
// choice is written and with the file lock held.
import { join } from "node:path";
import { answeredBatch, endBatch, holds } from "../ask/items.js";
import { learnNames, readBlocklist } from "../clean/learned.js";
import { allChoices, choiceOf, offNames } from "../project/choices.js";
import { ancestors, placesOf, projectOf } from "../project/key.js";
import { Drafts, type DeleteReason } from "../insight/drafts.js";
import { isOff } from "../state/off.js";
import { Box, boundTo, readState, wipeAsk } from "../state/store.js";
import { removeDir } from "../state/remove.js";
import type { Paths } from "../paths.js";
import type { Ctx } from "./ctx.js";
import type { Owner } from "../insight/types.js";

export const NOT_DELETED = "Work that waits on this computer could not be deleted now. Nothing is sent before it is deleted; run the command again to try now.";

/** Written down first, so a crash or a busy list only delays it: the helper deletes it before anything more is sent. */
export function deleteLater(ctx: Ctx, owner: Owner, reason: DeleteReason, projectId?: string): void {
  const c = ctx.controls();
  ctx.saveControls({ ...c, purge: [...(c.purge ?? []), { installId: owner.installId, accountId: owner.accountId, reason, ...(projectId === undefined ? {} : { projectId }) }] });
}

/** False: the waiting list is busy or cannot be read, so it must not be used now. */
export async function purge(ctx: Ctx): Promise<boolean> {
  try {
    for (let next = ctx.controls().purge?.[0]; next; next = ctx.controls().purge?.[0]) {
      await ctx.drafts.deleteAll(next, next.reason, next.projectId);
      const { purge: all, ...c } = ctx.controls();
      ctx.saveControls(all && all.length > 1 ? { ...c, purge: all.slice(1) } : c);
    }
    return true;
  } catch {
    return false;
  }
}

/** Unsent work in the spool, not a project choice (a No must be told). `refs`: only of these projects. */
function forgetWork(ctx: Ctx, refs?: ReadonlySet<string>): void {
  const work = ctx.spool.items().filter((i) => (i.state === "pending" || i.state === "held" || i.state === "signed") && !i.lost && i.draft?.content?.kind === "insights" && (!refs || refs.has(i.draft.content.project_ref)));
  ctx.spool.forget(new Set(work.map((i) => i.id)));
}

/** The person paused or turned Owl off, everywhere or (`cwd`) in one folder. False: it could not all be deleted now. */
export async function deleteStopped(ctx: Ctx, cwd?: string): Promise<boolean> {
  const who = boundTo(ctx.paths);
  if (!who) return true; // nobody is bound, so nothing can wait
  const box = Box.open(ctx.paths);
  if (cwd === undefined || !box) {
    deleteLater(ctx, who, readState(ctx.paths.stateFile).global === "paused" ? "paused" : "off");
    forgetWork(ctx);
    return purge(ctx);
  }
  const places = placesOf(cwd);
  const own = projectOf(cwd)?.key;
  // the folder's own project, and every project in the folder
  const hit = allChoices(box).filter((c) => c.key === own || ancestors(c.path).some((p) => places.includes(p)));
  return deleteProjects(ctx, who, hit);
}

/** The waiting work of these projects. False: it could not all be deleted now. */
export async function deleteProjects(ctx: Ctx, who: Owner, off: { ref: string }[]): Promise<boolean> {
  for (const c of off) deleteLater(ctx, who, "project_off", c.ref);
  if (off.length > 0) forgetWork(ctx, new Set(off.map((c) => c.ref)));
  return purge(ctx);
}

/** Disconnect, once the key is gone. Throws when the list is busy; then the owner stays known and the next run ends it. */
export async function deleteForDisconnect(paths: Paths): Promise<void> {
  const who = boundTo(paths);
  const dir = join(paths.root, "insight");
  if (who) await new Drafts(dir, () => Promise.reject(new Error("no key"))).deleteAll(who, "disconnected");
  wipeAsk(paths);
  removeDir(dir);
}

/**
 * The person's answers about waiting items, once each, under the file lock. If anything the box was made under has changed
 * they are dropped: the items are not sent and go with the next batch. A busy list leaves them for the next run.
 */
export async function applyAnswers(ctx: Ctx): Promise<void> {
  const box = Box.open(ctx.paths);
  const done = box && answeredBatch(box);
  if (!box || !done || box.who.installId !== ctx.vault().install?.install_id) return;
  const { ground, answers } = done;
  const paused = isOff(ctx.paths) || readState(ctx.paths.stateFile).global !== "on" || ctx.controls().server_state === "paused";
  const good = (): boolean => !paused && holds(box, ground);
  const c = choiceOf(box, ground.key);
  const off = offNames(box); // unknown: a left-out name could slip through, so nothing goes
  if (c && off && good()) {
    const names = { ...(await learnNames(c.path, readBlocklist(join(ctx.paths.policyDir, "blocklist.json")))), off };
    try {
      for (const a of answers) if (good()) await ctx.drafts.answer(box.who, a.id, a.yes, ctx.now(), names);
    } catch {
      return;
    }
  }
  endBatch(box);
}
