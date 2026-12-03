// Deleting what waits on this computer (LLD §7): pause, off, project off, a new connect and disconnect. Called after the new
// choice is written and with the file lock held.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { answeredBatch, endBatch, holds } from "../ask/items.js";
import { learnNames, readBlocklist } from "../clean/learned.js";
import { allChoices, choiceOf, folderOff, offNames, yesOf, type Choice } from "../project/choices.js";
import { ancestors, placesOf, projectOf } from "../project/key.js";
import { Drafts, type DeleteReason } from "../insight/drafts.js";
import { isOff } from "../state/off.js";
import { Box, boundTo, orderFiles, readOrder, readState, saveOrder, wipeAsk, type Mode, type Order } from "../state/store.js";
import { removeDir } from "../state/remove.js";
import type { Paths } from "../paths.js";
import type { Ctx } from "./ctx.js";
import type { Owner } from "../insight/types.js";

export { endIfDisconnected } from "../state/store.js";

export const NOT_DELETED = "Work that waits on this computer could not be deleted now. Nothing is sent before it is deleted; run the command again to try now.";

/** Written down first, so a crash or a busy list only delays it: the helper deletes it before anything more is sent. */
export function deleteLater(ctx: Ctx, owner: Owner, reason: DeleteReason): void {
  saveOrder(ctx.paths, { installId: owner.installId, accountId: owner.accountId, reason });
}

/** Carries out every order, under the file lock. False: something is busy or cannot be read, so nothing may be sent now. */
export async function purge(ctx: Ctx): Promise<boolean> {
  try {
    // an earlier build of this version kept them in the controls
    for (let next = ctx.controls().purge?.[0]; next; next = ctx.controls().purge?.[0]) {
      const { projectId, ...o } = next;
      await carryOut(ctx, projectId === undefined ? o : { ...o, projects: [projectId] });
      const { purge: all, ...c } = ctx.controls();
      ctx.saveControls(all && all.length > 1 ? { ...c, purge: all.slice(1) } : c);
    }
    for (const file of orderFiles(ctx.paths)) {
      const order = readOrder(file) ?? everything(ctx);
      if (!order) return false;
      await carryOut(ctx, order);
      rmSync(file); // last: until here every step may be repeated
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * The drafts under a Yes that no longer stands go, also without an order (a kill before it was saved). Under the file lock.
 * A choice that cannot be read now holds its drafts. Busy: the next run does it; nothing of it is sent.
 */
export async function sweepDrafts(ctx: Ctx): Promise<void> {
  const box = Box.open(ctx.paths);
  if (!box || box.who.installId !== ctx.vault().install?.install_id || !existsSync(join(ctx.drafts.dir, "drafts.enc"))) return;
  try {
    await ctx.drafts.change({ installId: box.who.installId, accountId: box.who.accountId }, (c) => {
      const { all, sure } = box.readAll<Choice>("choices"); // one read: what it could not see holds
      const keep = (d: { projectId: string; yes?: string }): boolean => {
        const x = all.find((y) => y.ref === d.projectId);
        return x ? x.included && (d.yes === undefined || d.yes === yesOf(x)) : !sure;
      };
      c.ready = c.ready.filter(keep);
      c.waiting = c.waiting.filter(keep);
    });
  } catch {
    // the next run
  }
}

/** A damaged order: all work of whoever is connected, the only work that could be sent. */
function everything(ctx: Ctx): Order | undefined {
  const who = boundTo(ctx.paths);
  return who && { installId: who.installId, accountId: who.accountId, reason: "off" };
}

async function carryOut(ctx: Ctx, o: Order): Promise<void> {
  forgetWork(ctx, o);
  if (!o.projects) return ctx.drafts.deleteAll(o, o.reason);
  for (const p of o.projects) await ctx.drafts.deleteAll(o, o.reason, p);
}

/** The owner's unsent work in the spool, not a project choice (a No must be told). */
function forgetWork(ctx: Ctx, o: Order): void {
  const work = ctx.spool.items().filter((i) => {
    if ((i.state !== "pending" && i.state !== "held" && i.state !== "signed") || i.lost || i.draft?.content?.kind !== "insights") return false;
    if (o.reason === "consent_off" && i.state === "signed" && i.signed?.record.kind === "held") return false; // content-free: it tells the server of the refused one
    return i.boundTo === o.installId && i.draft.account_id === o.accountId && (!o.projects || o.projects.includes(i.draft.content.project_ref));
  });
  ctx.spool.forget(new Set(work.map((i) => i.id)));
}

/**
 * What the person's pause, off or (`on`) the end of one means for the work that waits now: the order to delete it, if any
 * work can be meant. `on` asks for it again, in case the first order was cut off or could not be saved.
 */
export function orderFor(paths: Paths, mode: Mode, cwd: string | undefined): Order | undefined {
  const who = boundTo(paths);
  if (!who) return undefined; // nobody is bound, so nothing can wait
  const owner = { installId: who.installId, accountId: who.accountId };
  const was = readState(paths.stateFile).global;
  const box = Box.open(paths);
  if (cwd === undefined) return mode === "on" && was === "on" ? undefined : { ...owner, reason: mode === "on" ? "off" : mode };
  const off = (p: string): boolean => folderOff(paths.stateFile, p);
  const places = placesOf(cwd);
  if (!box) return mode === "on" && !places.some(off) ? undefined : { ...owner, reason: "off" };
  const own = projectOf(cwd)?.key;
  // the folder's own project, and every project in the folder
  const hit = allChoices(box).filter((c) => c.key === own || ancestors(c.path).some((p) => places.includes(p)));
  if (hit.length === 0 || (mode === "on" && ![...places, ...hit.map((c) => c.path)].some(off))) return undefined;
  return { ...owner, reason: "project_off", projects: hit.map((c) => c.ref) };
}

/** The person paused or turned Owl off, everywhere or (`cwd`) in one folder. False: it could not all be deleted now. */
export async function deleteStopped(ctx: Ctx, cwd?: string): Promise<boolean> {
  const { global } = readState(ctx.paths.stateFile);
  const order = orderFor(ctx.paths, global === "paused" ? "paused" : "off", cwd);
  if (order) saveOrder(ctx.paths, order);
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
  // all of it is read again before each answer
  const paused = (): boolean => isOff(ctx.paths) || readState(ctx.paths.stateFile).global !== "on" || ctx.controls().server_state === "paused";
  const good = (): boolean => !paused() && holds(box, ground);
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
