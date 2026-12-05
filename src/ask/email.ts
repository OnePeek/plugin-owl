// The git email question (LLD 4e "Git email"; decisions 1045, 1046 and 1053). The helper keeps the person's GitHub
// addresses sealed (`ask/email-offer`, fetched at most once a server day while a project waits); the hook asks Claude to
// ask once with AskUserQuestion, at SessionStart when the offer is ready, else at the first prompt; at most once per server
// day per project, never on a Not-now day. The answer comes back through the PostToolUse fields the hook already reads:
// Owl keeps no address, only a flag (`notes/email-set/<choice key>`) or the Not-now date (`notes/email-not-now/<choice key>`).
// Plain notes are content-free; the waiting note (`notes/no-git-email/<choice key>`) is the helper's.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { serverOffset } from "./clock.js";
import { macAddresses } from "../run/input.js";
import { answersOf, HEADER, inputQuestions } from "../project/question.js";
import { type Box, noEmailDir, readJson, writeJsonPrivate } from "../state/store.js";
import { EMAIL_NOT_NOW, EMAIL_QUESTION, emailAskContext } from "../words/state.js";

/** The sealed offer (under the ask folder, so a disconnect or an account switch wipes it). */
export interface EmailOffer {
  date: string;
  github: "connected" | "not_connected";
  emails: string[];
}

const OFFER = "email-offer";
/** AskUserQuestion takes 4 options: up to 3 addresses and Not now; another one goes in the built-in Other field (1053). */
export const MAX_OFFERED = 3;
const KEY = /^[0-9a-f]{64}$/;
const ADDRESS = /^[^\s@<>"`]{1,64}@[^\s@<>"`]{1,190}$/;

export const emailSetDir = (root: string): string => join(root, "notes", "email-set");
export const emailNotNowDir = (root: string): string => join(root, "notes", "email-not-now");
const askedDir = (root: string): string => join(root, "notes", "email-asked");

export const serverDay = (root: string, now: number): string => new Date(now + serverOffset({ root })).toISOString().slice(0, 10);

export function saveEmailOffer(box: Box, offer: EmailOffer): void {
  box.write(OFFER, { date: offer.date, github: offer.github, emails: offer.emails.filter((e) => ADDRESS.test(e)).slice(0, MAX_OFFERED) });
}

export function readEmailOffer(box: Box): EmailOffer | undefined {
  const v = box.read<Partial<EmailOffer>>(OFFER);
  if (!v || typeof v.date !== "string" || (v.github !== "connected" && v.github !== "not_connected") || !Array.isArray(v.emails)) return undefined;
  return { date: v.date, github: v.github, emails: v.emails.filter((e): e is string => typeof e === "string" && ADDRESS.test(e)) };
}

/** The addresses offered: the GitHub ones first, then this Mac's defaults; at most 3, no repeats. */
export function offered(offer: EmailOffer | undefined, mac: () => string[] = macAddresses): string[] {
  return [...new Set([...(offer?.emails ?? []), ...mac()])].slice(0, MAX_OFFERED);
}

/** Whether the project behind this choice key waits for the email and may be asked today (reads only). */
function mayAsk(root: string, key: string, day: string): boolean {
  if (!KEY.test(key) || !existsSync(join(noEmailDir(root), key))) return false; // the usual case: one look
  if (existsSync(join(emailSetDir(root), key))) return false; // answered: the helper has not handled it yet
  return readJson<{ date?: unknown }>(join(emailNotNowDir(root), key), {}).date !== day;
}

/** Of many hooks exactly one takes today's ask for the key (an exclusive create); older days of the key go. */
function takeToday(root: string, key: string, day: string): boolean {
  const dir = askedDir(root);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, `${key}.${day}`), "", { flag: "wx", mode: 0o600 });
  } catch {
    return false; // asked today already, or the folder cannot be written: never twice
  }
  try {
    for (const n of readdirSync(dir)) if (n.startsWith(`${key}.`) && n !== `${key}.${day}`) rmSync(join(dir, n), { force: true });
  } catch {
    // an old marker only takes room
  }
  return true;
}

/**
 * The instruction that starts the email flow for this project, or undefined. At SessionStart only when today's offer is
 * ready (the helper fetched it this server day); at a prompt with whatever is there (this Mac's defaults at least).
 */
export function emailAsk(box: Box, key: string, at: "start" | "prompt", now: number, mac?: () => string[]): string | undefined {
  const root = box.paths.root;
  const day = serverDay(root, now);
  if (!mayAsk(root, key, day)) return undefined;
  const offer = readEmailOffer(box);
  if (at === "start" && offer?.date !== day) return undefined; // not ready: the first prompt asks
  if (!takeToday(root, key, day)) return undefined;
  return emailAskContext(HEADER, offered(offer, mac));
}

/** The AskUserQuestion input is Owl's email question alone (so the item box's checks leave it be). */
export function isEmailBox(input: unknown): boolean {
  const qs = inputQuestions(input);
  return qs.length === 1 && (qs[0] as Record<string, unknown> | undefined)?.["header"] === HEADER && (qs[0] as Record<string, unknown>)["question"] === EMAIL_QUESTION;
}

/**
 * PostToolUse of AskUserQuestion: the person's answer to the email question for this project. Not now keeps today's date;
 * an address (picked or typed in Other) sets the flag, and the helper makes the next past attempt. Never keeps the address.
 */
export function emailAnswered(root: string, key: string | undefined, ev: Record<string, unknown>, now: number): "not_now" | "set" | undefined {
  if (!key || !KEY.test(key) || !existsSync(join(noEmailDir(root), key))) return undefined;
  const answers = answersOf(ev);
  if (!answers) return undefined;
  for (const q of inputQuestions(ev["tool_input"])) {
    const { header, question } = (q ?? {}) as Record<string, unknown>;
    if (header !== HEADER || question !== EMAIL_QUESTION) continue;
    const said = answers[EMAIL_QUESTION];
    if (typeof said !== "string") return undefined;
    if (said.trim() === EMAIL_NOT_NOW) {
      writeJsonPrivate(join(emailNotNowDir(root), key), { date: serverDay(root, now) });
      return "not_now";
    }
    if (!ADDRESS.test(said.trim())) return undefined;
    writeJsonPrivate(join(emailSetDir(root), key), {});
    return "set";
  }
  return undefined;
}
