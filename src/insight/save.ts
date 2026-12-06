// What the save tool does with an answer. It writes checked drafts and starts the helper, which signs and sends them at once
// (decision 621); it cannot sign, send or change a choice itself. No valid token means nothing is saved. Project, chat,
// period and owner come from the token, never from the answer. Items the filter blocks become one content-free `withheld`
// record (source `filter`); flagged items wait only for the one review box this save offers (at most 4), the rest are a No.
import { randomUUID } from "node:crypto";
import { screenWhole, type V3Names } from "../clean/v3.js";
import { MAX_READY, withheld, type Drafts } from "./drafts.js";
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
  /** After a good save: the box about this save's flagged items (`ids`), or none. */
  offer?: (ticket: AskTicket, ids: string[]) => Promise<BoxQuestion[]>;
  /** Starts the helper, which sends what is ready now. Never throws. */
  kick?: () => void;
  /** After a good save: notes it for the chat's next hook, which shows the Owl line (no content). Never throws. */
  noteSaved?: (ticket: AskTicket) => void;
}

/** Claude Code's box takes at most four questions. */
export const MAX_OFFER = 4;
export type SaveResult = { ok: true; saved: number; waiting: number; left_out: number; offer?: BoxQuestion[] } | { ok: false; why: "form" | "token" | "full" | "busy"; problem?: string };

const NO_TOKEN: SaveResult = { ok: false, why: "token" };

export async function saveInsight(d: SaveDeps, args: unknown): Promise<SaveResult> {
  const read = readForm(args);
  if (!read.ok) return { ok: false, why: "form", problem: read.problem };
  const { form } = read;
  let answered: AskTicket | undefined;
  let flagged: string[] = [];
  // the token is used only at the very end, when the draft is ready to be put in place: a refusal before that keeps it
  try {
    const first = await d.owner();
    if (!first) return NO_TOKEN; // before sign-in nothing is written, not even the lock
    const saved = await d.drafts.change(first, async (c, dropOthers, onCommit): Promise<SaveResult> => {
      const now = d.now();
      const ticket = d.peekToken(form.token, now);
      if (!ticket) return NO_TOKEN;
      // asked again now that the lock is held: a disconnect or a new account may have come in between
      const owner = await d.owner();
      if (!owner || !sameOwner(owner, first)) return NO_TOKEN;
      dropOthers(); // this owner is the one signed in now
      if (!sameOwner(owner, ticket)) return NO_TOKEN;
      const { allowed, names: known, yes } = await d.project(ticket.projectId);
      if (!allowed) return NO_TOKEN;
      const names = { ...known, off: [...known.off, ...(ticket.offNames ?? [])] };

      // the declared private names are used here and nowhere else: no draft, record or file holds them
      const { items: clean, skills } = screenWhole(form.items, form.skills, form.private_names, names);
      const sure = clean.filter((i) => !i.ask_user);
      const doubtful = clean.filter((i) => i.ask_user);
      const shown = doubtful.slice(0, MAX_OFFER);
      const blocked = form.items.length - clean.length;
      const unshown = doubtful.length - shown.length; // never in a box, so a No
      if (c.ready.length + 3 > MAX_READY) return { ok: false, why: "full" };
      const left_out = blocked + form.skills.length - skills.length;

      const { projectId, sessionId, source, periodStart, periodEnd, sessionRef, consentVersion, facts, window } = ticket;
      const about = { projectId, sessionId, source, periodStart, periodEnd, installId: owner.installId, accountId: owner.accountId, createdAt: now, ...(sessionRef === undefined ? {} : { sessionRef }), ...(consentVersion === undefined ? {} : { consentVersion }), ...(yes === undefined ? {} : { yes }), ...(window === undefined ? {} : { window }) };
      if (sure.length > 0) c.ready.push({ id: randomUUID(), ...about, items: sure.map(({ topic, text }) => ({ topic, text, asked: false })), skills, commitIds: form.commit_ids, ...(facts === undefined ? {} : { facts }) });
      c.ready.push(...withheld(about, "filter", blocked, now), ...withheld(about, "review", unshown, now));
      const waiting = shown.map(({ topic, text }) => ({ id: randomUUID(), ...about, topic, text }));
      c.waiting.push(...waiting);
      onCommit(() => d.takeToken(form.token, now) !== null);
      answered = ticket;
      flagged = waiting.map((w) => w.id);
      return { ok: true, saved: sure.length, waiting: shown.length, left_out };
    });
    if (saved?.ok) {
      d.kick?.();
      if (answered) d.noteSaved?.(answered);
    }
    return saved?.ok && answered ? await withOffer(d, saved, answered, flagged) : (saved ?? NO_TOKEN);
  } catch {
    return { ok: false, why: "busy" };
  }
}

/** The answer is saved already: whatever goes wrong here leaves it as it is. */
async function withOffer(d: SaveDeps, saved: SaveResult & { ok: true }, ticket: AskTicket, ids: string[]): Promise<SaveResult> {
  if (ids.length === 0) return saved;
  try {
    const offer = (await d.offer?.(ticket, ids)) ?? [];
    return offer.length > 0 ? { ...saved, offer } : saved;
  } catch {
    return saved;
  }
}
