// The review box about flagged items (decisions 516, 621). Each save with flagged items opens one batch, shown at once; before the box is drawn the hook compares Claude's
// input with the batch, after it the hook takes the person's answer; the helper applies it. These files hold item ids and keyed
// hashes, never an item's text: their key is an ordinary file, so the hook needs no key store.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { answersOf, callId, HEADER, inputQuestions, prefilled, sameQuestion, YES, YES_NO } from "../project/question.js";
import { choiceOf, projectAllowed, yesOf } from "../project/choices.js";
import { epoch, itemsDir } from "../state/store.js";
import { removeDir } from "../state/remove.js";
import { chatAllowed, sessionDir } from "./session.js";
/** A batch is over when its chat ended (its items count as No), or when the next save opens one. */
export const chatEnded = (box, chat) => existsSync(box.path(`${chat}/ended`));
/**
 * A box not answered this long after its save counts as No ("Box closed = No"): closed with Esc, or its chat killed with no
 * SessionEnd. The next hook or helper run then counts its items as No, with no further save needed.
 */
export const BOX_EXPIRY_MS = 5 * 60_000;
const expired = (b, now) => now - b.at >= BOX_EXPIRY_MS;
const OPEN = "items/open";
const shownRel = (b) => `items/shown.${b.id}`;
const answeredRel = (b) => `items/answered.${b.id}`;
const hashOf = (box, question) => box.name(`item:${question}`);
const OPTIONS = YES_NO("Only this text is sent to OnePeek.", "It is not sent, and it is deleted from this computer.");
/** The text word for word. A text that a box cannot show exactly is never offered (`showable`). */
export const itemQuestion = (text) => ({ question: `Send this to OnePeek? "${text}"`, header: HEADER, options: OPTIONS, multiSelect: false });
export const showable = (text) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text);
/** Everything the batch was made under still holds. */
export function holds(box, g) {
    const { who } = box;
    if (g.installId !== who.installId || g.accountId !== who.accountId || g.consentVersion !== who.consentVersion || g.epoch !== epoch(box.paths.root))
        return false;
    const c = choiceOf(box, g.key);
    return c !== undefined && yesOf(c) === g.yes && projectAllowed(box, c);
}
/** The last batch: `busy`, its answer is not applied yet; `undrawn`, its items, if the person never saw the box. */
export function lastBatch(box) {
    const b = box.read(OPEN);
    if (!b)
        return { busy: false, undrawn: [] };
    return { busy: existsSync(box.path(answeredRel(b))), undrawn: existsSync(box.path(shownRel(b))) ? [] : b.items };
}
/** The items of the open batch that may still be answered: the helper counts every other flagged item as a No. */
export function openItems(box, now) {
    const b = box.read(OPEN);
    return b && !chatEnded(box, b.chat) && !expired(b, now) ? b.items : [];
}
/** A review box is offered and not answered yet, nor closed or left past its expiry (status `waiting_review`). */
export function reviewWaits(box, now) {
    const b = box.read(OPEN);
    return b !== undefined && !chatEnded(box, b.chat) && !expired(b, now) && !existsSync(box.path(answeredRel(b)));
}
/** Ends the last batch. With items, opens the next one in this chat. */
export function openBatch(box, sessionId, ground, items, now) {
    endBatch(box);
    if (items.length === 0)
        return true;
    const b = { ...ground, id: randomUUID(), chat: sessionDir(box, sessionId), items: items.map((i) => i.id), hashes: items.map((i) => hashOf(box, itemQuestion(i.text).question)), at: now };
    box.write(OPEN, b);
    if (ground.epoch === epoch(box.paths.root))
        return true;
    endBatch(box); // a pause or an off came in between
    return false;
}
export const endBatch = (box) => removeDir(itemsDir(box.paths.root));
/** The batch this chat may still answer. */
function live(box, sessionId, now) {
    const b = box.read(OPEN);
    if (!b || b.chat !== sessionDir(box, sessionId) || now < b.at || expired(b, now) || chatEnded(box, b.chat))
        return undefined;
    return holds(box, b) && chatAllowed(box, sessionId) && !existsSync(box.path(answeredRel(b))) ? b : undefined;
}
const wording = (q) => {
    const t = q && typeof q === "object" ? q["question"] : undefined;
    return typeof t === "string" ? t : undefined;
};
const isOwl = (q) => {
    const h = q && typeof q === "object" ? q["header"] : undefined;
    return typeof h === "string" && h.trim().toLowerCase() === HEADER.toLowerCase();
};
/** All questions, in order, unchanged: the wordings, or undefined. */
function exact(box, b, input) {
    const qs = inputQuestions(input);
    if (qs.length !== b.hashes.length)
        return undefined;
    const out = [];
    for (const [i, q] of qs.entries()) {
        const text = wording(q);
        if (text === undefined || hashOf(box, text) !== b.hashes[i] || !sameQuestion(q, { ...itemQuestion(""), question: text }))
            return undefined;
        out.push(text);
    }
    return out;
}
/** PreToolUse. `deny`: an Owl box that is not the one offered, or that has an answer in it, so nobody answers wrong text. */
export function itemsShown(box, sessionId, ev, now) {
    const b = live(box, sessionId, now);
    if (!b)
        return undefined;
    const input = ev["tool_input"];
    if (exact(box, b, input) && !prefilled(input)) {
        // drawn once: the same call may run its hook again, another call would get an answer that counts for nothing
        if (box.create(shownRel(b), { call: callId(ev) }))
            return undefined;
        const first = box.read(shownRel(b))?.call;
        return first === undefined || first === callId(ev) ? undefined : "deny";
    }
    const mine = inputQuestions(input).some((q) => isOwl(q) || b.hashes.includes(hashOf(box, wording(q) ?? "")));
    return mine ? "deny" : undefined;
}
/** PostToolUse: the person's real answer, taken once. True: there is one to apply. */
export function itemsAnswered(box, sessionId, ev, now) {
    const b = live(box, sessionId, now);
    if (!b)
        return false;
    const call = box.read(shownRel(b))?.call;
    const asked = exact(box, b, ev["tool_input"]);
    const answers = answersOf(ev);
    if (!call || call !== callId(ev) || !asked || !answers)
        return false;
    const clear = Object.keys(answers).every((k) => asked.includes(k));
    return box.create(answeredRel(b), asked.map((q, i) => ({ id: b.items[i], yes: clear && answers[q] === YES })));
}
/** For the helper: the batch that was answered. */
export function answeredBatch(box) {
    const b = box.read(OPEN);
    const answers = b && box.read(answeredRel(b));
    return answers ? { ground: b, answers } : undefined;
}
