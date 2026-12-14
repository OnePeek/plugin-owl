// The review tool (LLD 4c "Review box"): Claude calls it with the review token the first prompt of a chat got. It is the only
// place that reads waiting daily and past items. Each item is filtered again before it is shown (F11: a blocked one becomes
// a content-free No); at most four go into one box, word for word; the rest wait for a later chat. This text is part of the
// rules hash.
import { screenV3, type V3Names } from "../clean/v3.js";
import { itemQuestion, lastBatch, openBatch, openItems, showable, takeShown, type Ground } from "../ask/items.js";
import { takeReview } from "../ask/review.js";
import { quiet } from "../ask/token.js";
import type { ReviewAnswer, WaitingReviewItem, WaitingReviewStore } from "../ask/waiting.js";
import { MAX_OFFER } from "../insight/save.js";
import type { Paths } from "../paths.js";
import { Box } from "../state/store.js";
import { ASK, TOKEN_ONLY } from "./tool.js";

export const REVIEW_TOOL = {
  name: "review_waiting",
  description: `${TOKEN_ONLY} Shows the person highlights from OnePeek Owl's background report that wait for their review. Call it only when Owl asked, once, with the token from that note.`,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["token"],
    properties: { token: { type: "string", maxLength: 64, description: "The token from Owl's note." } },
  },
} as const;

export interface ReviewDeps {
  paths: Paths;
  store: WaitingReviewStore;
  now: () => number;
  /** The names the filter must keep out for this project, or null when it may not be asked now. */
  names: (projectRef: string) => Promise<V3Names | null>;
}

const NOTHING = { text: "Nothing waits for review now. Do not try again.", isError: false };

/** A text the box can show, the filter lets through, and no earlier item had. */
function showableItems(items: readonly WaitingReviewItem[], names: V3Names): { show: WaitingReviewItem[]; blocked: WaitingReviewItem[] } {
  const seen = new Set<string>();
  const show: WaitingReviewItem[] = [];
  const blocked: WaitingReviewItem[] = [];
  for (const i of items) {
    if (!showable(i.text) || screenV3(i.text, names) !== null || seen.has(i.text)) blocked.push(i);
    else if (show.length < MAX_OFFER) {
      seen.add(i.text);
      show.push(i);
    }
  }
  return { show, blocked };
}

export async function reviewWaiting(d: ReviewDeps, args: unknown): Promise<{ text: string; isError: boolean }> {
  const token = args && typeof args === "object" ? (args as Record<string, unknown>)["token"] : undefined;
  const box = quiet(d.paths) ? undefined : Box.open(d.paths);
  const t = box && typeof token === "string" ? takeReview(box, token) : undefined;
  if (!box || !t) return { text: "Owl has no open review for this token. Do not try again.", isError: true };
  const now = d.now();
  const names = await d.names(t.projectRef);
  if (!names || lastBatch(box).busy) return NOTHING;
  await takeShown(box, (ids, at) => d.store.offered(ids, at)); // a box drawn already is never offered again
  const open = new Set(openItems(box, now)); // a box another chat may still draw: its items wait for a later chat
  const { show, blocked } = showableItems((await d.store.waiting(t.projectRef, now)).filter((i) => !open.has(i.id)), names);
  if (blocked.length > 0) await d.store.settle(blocked.map((i): ReviewAnswer => ({ id: i.id, yes: false })), now);
  if (show.length === 0) return NOTHING;
  const ground: Ground = { installId: t.installId, accountId: t.accountId, consentVersion: t.consentVersion, key: t.key, yes: t.yes, epoch: t.epoch, origin: "background" };
  // offered only once the hook lets the exact box be drawn (src/ask/items.ts takeShown); a box never drawn ends at this turn's
  // Stop or the next run, and its items wait for a later chat
  if (!openBatch(box, t.sessionId, ground, show, now)) return NOTHING;
  return { text: `For the person to review: ${show.length}.${ASK(show.map((i) => itemQuestion(i.text)))}`, isError: false };
}
