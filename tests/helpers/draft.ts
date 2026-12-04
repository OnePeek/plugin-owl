// Invented drafts for the spool, as the helper's intake puts them there, to exercise signing and sending.
import type { Ctx } from "../../src/cli/ctx.js";
import { withLock } from "../../src/cli/lock.js";
import type { ReadyDraft } from "../../src/insight/types.js";
import { allChoices, markChoiceSent, setChoice, yesOf, type Choice } from "../../src/project/choices.js";
import { insightContent } from "../../src/record/build.js";
import type { Draft } from "../../src/spool/index.js";
import { Box, type Binding } from "../../src/state/store.js";

export const SHOP = { key: "key-shop", name: "shop", path: "/work/shop", kind: "git" as const };
export const TEXT = "Fixed invented stale prices after bulk updates by versioning cache entries.";

export const idOf = (id: string): string => `00000000-0000-4000-8000-${Buffer.from(id).toString("hex").padStart(12, "0").slice(-12)}`;

/** The box of the connected person; throws before sign-in or without consent. */
export function boxOf(ctx: Pick<Ctx, "paths">): Box {
  const box = Box.open(ctx.paths);
  if (!box) throw new Error("test: nobody is connected");
  return box;
}

/** The person said yes to the invented project, and the helper has reported it already. */
export function includeShop(ctx: Pick<Ctx, "paths" | "now">): Choice {
  const box = boxOf(ctx);
  const c = setChoice(box, SHOP, true, ctx.now());
  markChoiceSent(box, c);
  return c;
}

/** A checked answer as the save tool leaves it. */
export function ready(id: string, now: number, who: Binding, projectId: string, over: Partial<ReadyDraft> = {}): ReadyDraft {
  return {
    id: idOf(id), projectId, sessionId: `tool-chat-${id}`, sessionRef: idOf(`r${id}`), source: "hourly", periodStart: "2026-11-20", periodEnd: "2026-11-20",
    installId: who.installId, accountId: who.accountId, consentVersion: who.consentVersion, createdAt: now,
    items: [{ topic: "highlight", text: TEXT, asked: false }], skills: ["TypeScript"], commitIds: [],
    facts: { started_at_device: new Date(now - 60_000).toISOString(), ended_at_device: new Date(now).toISOString(), turn_count: 1 },
    ...over,
  };
}

/** Puts checked answers where the save tool puts them. */
export async function saveReady(ctx: Ctx, ...drafts: ReadyDraft[]): Promise<void> {
  const box = boxOf(ctx);
  for (const d of drafts) {
    const c = allChoices(box).find((x) => x.ref === d.projectId);
    await ctx.drafts.change(d, (l) => void l.ready.push({ ...d, ...(c?.included ? { yes: yesOf(c) } : {}) }));
  }
}

export function draft(ctx: Ctx, id: string): Draft {
  const box = boxOf(ctx);
  const c = setOrGet(ctx, box);
  const d = ready(id, ctx.now(), box.who, c.ref);
  return { created_at_device: new Date(d.createdAt).toISOString(), account_id: d.accountId, content: insightContent(d, box.who.consentVersion), yes: yesOf(c) };
}

/** Adds drafts bound to the connected install (`bound: false`: as 0.2.0 wrote them, for no install). */
export async function addDrafts(ctx: Ctx, ids: string[], o: { bound?: boolean; held?: string } = {}): Promise<void> {
  await withLock(ctx.paths.lockFile, () => {
    for (const n of ids) {
      const id = idOf(n);
      ctx.spool.append({ t: "pending", id, at: ctx.now(), draft: draft(ctx, n), ...(o.bound === false ? {} : { install_id: ctx.vault().install!.install_id }) });
      if (o.held) ctx.spool.append({ t: "held", id, at: ctx.now(), reason: o.held });
    }
  });
}

function setOrGet(ctx: Ctx, box: Box): Choice {
  return box.list("choices").flatMap((n) => box.read<Choice>(`choices/${n}`) ?? []).find((c) => c.key === SHOP.key) ?? includeShop({ paths: box.paths, now: ctx.now });
}
