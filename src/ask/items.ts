// The review box about flagged items (decisions 516, 621). Each save with flagged items opens one batch, shown at once; before the box is drawn the hook compares Claude's
// input with the batch, after it the hook takes the person's answer; the helper applies it. These files hold item ids and keyed
// hashes, never an item's text: their key is an ordinary file, so the hook needs no key store.
import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { answersOf, callId, HEADER, inputQuestions, prefilled, sameQuestion, YES, YES_NO, type BoxQuestion } from "../project/question.js";
import { choiceOf, projectAllowed, yesOf } from "../project/choices.js";
import { epoch, itemsDir, type Box } from "../state/store.js";
import { removeDir } from "../state/remove.js";
import { chatAllowed, sessionDir } from "./session.js";

/** A batch is over when its chat ended (its items count as No), or when the next save opens one. */
export const chatEnded = (box: Box, chat: string): boolean => existsSync(box.path(`${chat}/ended`));

/**
 * A box not answered this long after its save counts as No ("Box closed = No"): closed with Esc, or its chat killed with no
 * SessionEnd. The next hook or helper run then counts its items as No, with no further save needed.
 */
export const BOX_EXPIRY_MS = 5 * 60_000;
const expired = (b: { at: number }, now: number): boolean => now - b.at >= BOX_EXPIRY_MS;

/** Why a batch counts: all of it must still hold when the box is drawn, when it is answered and when the answer is applied. */
export interface Ground {
  installId: string;
  accountId: string;
  consentVersion: string;
  /** The project's key and the Yes to it. */
  key: string;
  yes: string;
  epoch: string;
  /** `background`: the items are daily or past ones from the waiting store (`WaitingReviewStore.settle` applies the answer); else hourly drafts. */
  origin?: "background";
}
interface Batch extends Ground {
  id: string;
  /** The chat's own folder name: a keyed hash. */
  chat: string;
  items: string[];
  /** One keyed hash for each question, in order. */
  hashes: string[];
  at: number;
}

const OPEN = "items/open";
const shownRel = (b: Batch): string => `items/shown.${b.id}`;
const answeredRel = (b: Batch): string => `items/answered.${b.id}`;
const hashOf = (box: Box, question: string): string => box.name(`item:${question}`);

const OPTIONS = YES_NO("Only this text is sent to OnePeek.", "It is not sent, and it is deleted from this computer.");

/** The text word for word. A text that a box cannot show exactly is never offered (`showable`). */
export const itemQuestion = (text: string): BoxQuestion => ({ question: `Send this to OnePeek? "${text}"`, header: HEADER, options: OPTIONS, multiSelect: false });
export const showable = (text: string): boolean => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text);

/** Everything the batch was made under still holds. */
export function holds(box: Box, g: Ground): boolean {
  const { who } = box;
  if (g.installId !== who.installId || g.accountId !== who.accountId || g.consentVersion !== who.consentVersion || g.epoch !== epoch(box.paths.root)) return false;
  const c = choiceOf(box, g.key);
  return c !== undefined && yesOf(c) === g.yes && projectAllowed(box, c);
}

/** The last batch: `busy`, its answer is not applied yet; `undrawn`, its items, if the person never saw the box. */
export function lastBatch(box: Box): { busy: boolean; undrawn: string[] } {
  const b = box.read<Batch>(OPEN);
  if (!b) return { busy: false, undrawn: [] };
  return { busy: existsSync(box.path(answeredRel(b))), undrawn: existsSync(box.path(shownRel(b))) ? [] : b.items };
}

/** The items of the open batch that may still be answered: the helper counts every other flagged item as a No. */
export function openItems(box: Box, now: number): string[] {
  const b = box.read<Batch>(OPEN);
  return b && !chatEnded(box, b.chat) && !expired(b, now) ? b.items : [];
}

/** A review box is offered and not answered yet, nor closed or left past its expiry (status `waiting_review`). */
export function reviewWaits(box: Box, now: number): boolean {
  const b = box.read<Batch>(OPEN);
  return b !== undefined && !chatEnded(box, b.chat) && !expired(b, now) && !existsSync(box.path(answeredRel(b)));
}

/** Ends the last batch. With items, opens the next one in this chat. */
export function openBatch(box: Box, sessionId: string, ground: Ground, items: { id: string; text: string }[], now: number): boolean {
  endBatch(box);
  if (items.length === 0) return true;
  const b: Batch = { ...ground, id: randomUUID(), chat: sessionDir(box, sessionId), items: items.map((i) => i.id), hashes: items.map((i) => hashOf(box, itemQuestion(i.text).question)), at: now };
  box.write(OPEN, b);
  if (ground.epoch === epoch(box.paths.root)) return true;
  endBatch(box); // a pause or an off came in between
  return false;
}

export const endBatch = (box: Box): void => removeDir(itemsDir(box.paths.root));

/** The batch this chat may still answer. */
function live(box: Box, sessionId: string, now: number): Batch | undefined {
  const b = box.read<Batch>(OPEN);
  if (!b || b.chat !== sessionDir(box, sessionId) || now < b.at || expired(b, now) || chatEnded(box, b.chat)) return undefined;
  return holds(box, b) && chatAllowed(box, sessionId) && !existsSync(box.path(answeredRel(b))) ? b : undefined;
}

const wording = (q: unknown): string | undefined => {
  const t = q && typeof q === "object" ? (q as Record<string, unknown>)["question"] : undefined;
  return typeof t === "string" ? t : undefined;
};
const isOwl = (q: unknown): boolean => {
  const h = q && typeof q === "object" ? (q as Record<string, unknown>)["header"] : undefined;
  return typeof h === "string" && h.trim().toLowerCase() === HEADER.toLowerCase();
};

/** All questions, in order, unchanged: the wordings, or undefined. */
function exact(box: Box, b: Batch, input: unknown): string[] | undefined {
  const qs = inputQuestions(input);
  if (qs.length !== b.hashes.length) return undefined;
  const out: string[] = [];
  for (const [i, q] of qs.entries()) {
    const text = wording(q);
    if (text === undefined || hashOf(box, text) !== b.hashes[i] || !sameQuestion(q, { ...itemQuestion(""), question: text })) return undefined;
    out.push(text);
  }
  return out;
}

/** PreToolUse. `deny`: an Owl box that is not the one offered, or that has an answer in it, so nobody answers wrong text. */
export function itemsShown(box: Box, sessionId: string, ev: Record<string, unknown>, now: number): "deny" | undefined {
  const b = live(box, sessionId, now);
  if (!b) return undefined;
  const input = ev["tool_input"];
  if (exact(box, b, input) && !prefilled(input)) {
    if (b.origin === "background" && !noteShown(box, b, now)) return "deny"; // not shown unless it is never offered again
    // drawn once: the same call may run its hook again, another call would get an answer that counts for nothing
    if (box.create(shownRel(b), { call: callId(ev) })) return undefined;
    const first = box.read<{ call: string }>(shownRel(b))?.call;
    return first === undefined || first === callId(ev) ? undefined : "deny";
  }
  const mine = inputQuestions(input).some((q) => isOwl(q) || b.hashes.includes(hashOf(box, wording(q) ?? "")));
  return mine ? "deny" : undefined;
}

/**
 * Waiting daily and past items are offered (never offered again; closed or unanswered, a No) only when the person sees the
 * exact box (LLD 4c "Review box"). The hook never opens the waiting store: it leaves this content-free note of the batch's
 * item ids outside the batch, so it outlives the batch; the review tool and the helper mark the items offered from it.
 */
const SHOWN = "review-shown";
interface Shown {
  items: string[];
  at: number;
}
function noteShown(box: Box, b: Batch, now: number): boolean {
  try {
    box.write(`${SHOWN}/${b.id}`, { items: b.items, at: now } satisfies Shown);
    return true;
  } catch {
    return false;
  }
}

/** Marks the items of every box drawn so far as offered (`offered`: the waiting store's), then drops its note. */
export async function takeShown(box: Box, offered: (ids: readonly string[], at: number) => Promise<void>): Promise<void> {
  for (const n of box.list(SHOWN)) {
    const s = box.read<Shown>(`${SHOWN}/${n}`);
    if (s && Array.isArray(s.items) && s.items.length > 0) await offered(s.items, s.at);
    rmSync(box.path(`${SHOWN}/${n}`), { force: true });
  }
}

/**
 * A review batch of waiting items that was opened but never drawn ends: at the Stop of its own chat's turn (`sessionId`),
 * or at any run once its chat ended or its time is over. Its items were never offered, so they wait for a later chat.
 */
export function endUndrawn(box: Box, now: number, sessionId?: string): void {
  const b = box.read<Batch>(OPEN);
  if (!b || b.origin !== "background" || existsSync(box.path(shownRel(b)))) return;
  const over = sessionId !== undefined ? b.chat === sessionDir(box, sessionId) : chatEnded(box, b.chat) || expired(b, now);
  if (over) endBatch(box);
}

/** PostToolUse: the person's real answer, taken once. True: there is one to apply. */
export function itemsAnswered(box: Box, sessionId: string, ev: Record<string, unknown>, now: number): boolean {
  const b = live(box, sessionId, now);
  if (!b) return false;
  const call = box.read<{ call: string }>(shownRel(b))?.call;
  const asked = exact(box, b, ev["tool_input"]);
  const answers = answersOf(ev);
  if (!call || call !== callId(ev) || !asked || !answers) return false;
  const clear = Object.keys(answers).every((k) => asked.includes(k));
  return box.create(answeredRel(b), asked.map((q, i) => ({ id: b.items[i]!, yes: clear && answers[q] === YES })) satisfies ItemAnswer[]);
}

export interface ItemAnswer {
  id: string;
  yes: boolean;
}

/** For the helper: the batch that was answered. */
export function answeredBatch(box: Box): { ground: Ground; answers: ItemAnswer[] } | undefined {
  const b = box.read<Batch>(OPEN);
  const answers = b && box.read<ItemAnswer[]>(answeredRel(b));
  return answers ? { ground: b, answers } : undefined;
}
