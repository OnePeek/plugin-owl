// The review box for waiting daily and past items (LLD 4c "Review box"): at the first prompt of a chat at which items of
// its project wait, the hook adds a short fixed note with a one-use review token; the plug-in's `review_waiting` tool takes the
// token, reads the items (the only place that opens them) and offers the box. The hook itself sees no item, only the
// content-free marker of src/ask/waiting.ts. The answer is read by the same PreToolUse and PostToolUse hooks as an hourly
// box (src/ask/items.ts), with `origin: "background"`.
import { createHash, randomBytes } from "node:crypto";
import { renameSync, rmSync } from "node:fs";
import type { Box } from "../state/store.js";
import { epoch } from "../state/store.js";
import { choiceOf, projectAllowed, yesOf } from "../project/choices.js";
import { sessionDir } from "./session.js";
import { waitingFor } from "./waiting.js";

const TOKEN = /^[A-Za-z0-9_-]{32}$/;
const hash = (t: string): string => createHash("sha256").update(t).digest("hex");

/** What a review token was made for. */
export interface ReviewTicket {
  sessionId: string;
  key: string;
  projectRef: string;
  yes: string;
  epoch: string;
  installId: string;
  accountId: string;
  consentVersion: string;
  at: number;
}

export const reviewNote = (token: string): string =>
  [
    "OnePeek Owl: some highlights from a background report wait for the person's review.",
    `Before you answer the person, call the OnePeek Owl tool review_waiting once, with token "${token}".`,
    "If its reply gives a box for the person, call AskUserQuestion once with exactly that input. Never answer or reword it, and do not ask again if it is dismissed.",
    "Say nothing more about it, then answer the person's message as you were going to.",
  ].join(" ");

/**
 * At a prompt: the note, at the first prompt of a chat at which an item of this project waits and the project is included
 * (a chat whose first prompts found nothing waiting gets it later, once the items are there). The mark is made only when
 * the note is given, once per chat (O_EXCL), so the note never comes back in the same chat.
 */
export function reviewAtPrompt(box: Box, sessionId: string, key: string, now: number): string | undefined {
  const c = choiceOf(box, key);
  if (!c || !projectAllowed(box, c) || !waitingFor(box.paths, c.ref, now)) return undefined;
  if (!box.create(`${sessionDir(box, sessionId)}/prompted`, { at: now })) return undefined;
  const token = randomBytes(24).toString("base64url");
  const { who } = box;
  const t: ReviewTicket = { sessionId, key, projectRef: c.ref, yes: yesOf(c), epoch: epoch(box.paths.root), installId: who.installId, accountId: who.accountId, consentVersion: who.consentVersion, at: now };
  box.write(`review/${hash(token)}`, t);
  return reviewNote(token);
}

/** The ticket, once, and only while everything it was made under still holds. */
export function takeReview(box: Box, token: string): ReviewTicket | undefined {
  if (typeof token !== "string" || !TOKEN.test(token)) return undefined;
  const rel = `review/${hash(token)}`;
  const mine = `${rel}.${randomBytes(6).toString("hex")}.taken.tmp`;
  try {
    renameSync(box.path(rel), box.path(mine));
  } catch {
    return undefined;
  }
  const t = box.readAs<ReviewTicket>(mine, rel);
  rmSync(box.path(mine), { force: true });
  if (!t) return undefined;
  const { who } = box;
  const c = choiceOf(box, t.key);
  const same = t.installId === who.installId && t.accountId === who.accountId && t.consentVersion === who.consentVersion && t.epoch === epoch(box.paths.root);
  return same && c && c.ref === t.projectRef && yesOf(c) === t.yes && projectAllowed(box, c) ? t : undefined;
}
