// What the save tool does with an answer. It writes a checked draft and nothing else: it cannot sign, send or change a choice.
// No valid token means nothing is saved. Project, chat, period and owner come from the token, never from the answer.
import { randomUUID } from "node:crypto";
import { screenV3, type V3Names } from "../clean/v3.js";
import { MAX_READY, MAX_WAITING, type Drafts } from "./drafts.js";
import { readForm } from "./form.js";
import type { BoxQuestion } from "../project/question.js";
import { sameOwner, type AskTicket, type Owner, type TakeToken } from "./types.js";

export interface SaveDeps {
  drafts: Drafts;
  /** The ticket of a token that is good now, without using it. */
  peekToken: TakeToken;
  takeToken: TakeToken;
  now: () => number;
  /** The connected install and account, or null: not signed in, consent not yes, paused, off or disconnecting. Writes nothing. */
  owner: () => Promise<Owner | null>;
  /** Is the project included right now, the names that must not appear, and which Yes it is. */
  project: (projectId: string) => Promise<{ allowed: boolean; names: V3Names; yes?: string }>;
  /** After a good save: the box about waiting items of the ticket's project and chat, or none. */
  offer?: (ticket: AskTicket) => Promise<BoxQuestion[]>;
}
export type SaveResult = { ok: true; saved: number; waiting: number; left_out: number; offer?: BoxQuestion[] } | { ok: false; why: "form" | "token" | "full" | "busy"; problem?: string };

const NO_TOKEN: SaveResult = { ok: false, why: "token" };

export async function saveInsight(d: SaveDeps, args: unknown): Promise<SaveResult> {
  const read = readForm(args);
  if (!read.ok) return { ok: false, why: "form", problem: read.problem };
  const { form } = read;
  let answered: AskTicket | undefined;
  // the token is used only at the very end, when the draft is ready to be put in place: a refusal before that keeps it
  try {
    const first = await d.owner();
    if (!first) return NO_TOKEN; // before sign-in nothing is written, not even the lock
    const saved = await d.drafts.change(first, async (c, dropOthers, onCommit): Promise<SaveResult> => {
      const now = d.now();
      const ticket = d.peekToken(form.token, now);
      if (!ticket || now >= ticket.expiresAt) return NO_TOKEN;
      // asked again now that the lock is held: a disconnect or a new account may have come in between
      const owner = await d.owner();
      if (!owner || !sameOwner(owner, first)) return NO_TOKEN;
      dropOthers(); // this owner is the one signed in now
      if (!sameOwner(owner, ticket)) return NO_TOKEN;
      const { allowed, names: known, yes } = await d.project(ticket.projectId);
      if (!allowed) return NO_TOKEN;
      const names = { ...known, off: [...known.off, ...(ticket.offNames ?? [])] };

      const clean = form.items.filter((i) => screenV3(i.text, names) === null);
      const skills = form.skills.filter((s) => screenV3(s, names) === null);
      const sure = clean.filter((i) => !i.ask_user);
      const doubtful = clean.filter((i) => i.ask_user).slice(0, Math.max(0, MAX_WAITING - c.waiting.length));
      if (c.ready.length + Math.min(sure.length, 1) > MAX_READY || (clean.length > 0 && sure.length + doubtful.length === 0)) return { ok: false, why: "full" };
      const left_out = form.items.length - sure.length - doubtful.length + form.skills.length - skills.length;

      const { projectId, sessionId, source, periodStart, periodEnd, sessionRef, consentVersion, facts } = ticket;
      const about = { projectId, sessionId, source, periodStart, periodEnd, installId: owner.installId, accountId: owner.accountId, createdAt: now, ...(sessionRef === undefined ? {} : { sessionRef }), ...(consentVersion === undefined ? {} : { consentVersion }), ...(yes === undefined ? {} : { yes }) };
      if (sure.length > 0) c.ready.push({ id: randomUUID(), ...about, items: sure.map(({ topic, text }) => ({ topic, text, asked: false })), skills, commitIds: form.commit_ids, ...(facts === undefined ? {} : { facts }) });
      for (const { topic, text } of doubtful) c.waiting.push({ id: randomUUID(), ...about, topic, text });
      onCommit(() => d.takeToken(form.token, now) !== null);
      answered = ticket;
      return { ok: true, saved: sure.length, waiting: doubtful.length, left_out };
    });
    return saved?.ok && answered ? await withOffer(d, saved, answered) : (saved ?? NO_TOKEN);
  } catch {
    return { ok: false, why: "busy" };
  }
}

/** The answer is saved already: whatever goes wrong here leaves it as it is. */
async function withOffer(d: SaveDeps, saved: SaveResult & { ok: true }, ticket: AskTicket): Promise<SaveResult> {
  try {
    const offer = (await d.offer?.(ticket)) ?? [];
    return offer.length > 0 ? { ...saved, offer } : saved;
  } catch {
    return saved;
  }
}
