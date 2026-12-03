// The one-use token in each question. Stored only as a hash, with the project, chat, source and period it was made for. The
// save tool hands it back; with no valid token nothing is saved (AIP-H2.8). It has no expiry: a late answer is taken
// (decision 621); the next question of the project replaces it.
import { createHash, randomBytes } from "node:crypto";
import { renameSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { defaultPaths, type Paths } from "../paths.js";
import { allChoices, choiceOf, offNames, projectAllowed } from "../project/choices.js";
import { flagOff, isOff } from "../state/off.js";
import { Box, dropOpen, epoch, readJson, readState } from "../state/store.js";
import { reported } from "./claim.js";
import { chatAllowed, type Facts } from "./session.js";
import type { Window } from "./hourly.js";

/** The contract's `source` this build asks with. An item the person was asked about keeps the one it came with. */
export type Source = "hourly" | "session_start";

export interface AskTicket {
  /** The contract's random `project_ref`. */
  projectId: string;
  /** The tool's own chat id: stays on the device. Records carry `sessionRef`. */
  sessionId: string;
  sessionRef: string;
  source: Source;
  /** UTC days, `YYYY-MM-DD`. */
  periodStart: string;
  periodEnd: string;
  installId: string;
  accountId: string;
  consentVersion: string;
  /** Never for `past`. */
  facts?: Facts;
  /** Names of left-out projects, for the device filter. */
  offNames: string[];
  /** v4: the clock hour an hourly job covers; with the install, account and project it makes the job id (P1 `src/jobs/id`). */
  window?: Window;
}

export interface OpenInput {
  projectId: string;
  sessionId: string;
  sessionRef: string;
  source: Source;
  periodStart: string;
  periodEnd: string;
  facts?: Facts;
  window?: Window;
  now: number;
  /** Left-out names the question gave; the filter gets them too. */
  off?: string[];
  paths?: Paths;
}

interface Stored extends Omit<AskTicket, "offNames"> {
  key: string;
  rev: string;
  epoch: string;
  off: string[];
}

const TOKEN = /^[A-Za-z0-9_-]{32}$/;
const hash = (token: string): string => createHash("sha256").update(token).digest("hex");

/** Off, paused here or on the web, or blocked by the server: nothing is asked or saved. */
export function quiet(paths: Paths): boolean {
  const c = readJson<{ server_state?: string; blocked?: string }>(paths.controlsFile, {});
  return isOff(paths) || readState(paths.stateFile).global !== "on" || c.server_state === "paused" || c.blocked !== undefined;
}

/** Opens the one token of a project (an older one goes). Throws when nothing may be asked now. */
export function openToken(input: OpenInput): string {
  const paths = input.paths ?? defaultPaths();
  const at = epoch(paths.root); // before the checks: a pause or a No after them voids this token
  const box = Box.open(paths);
  const c = box && allChoices(box).find((x) => x.ref === input.projectId);
  if (!box || !c || quiet(paths) || !projectAllowed(box, c) || !chatAllowed(box, input.sessionId)) throw new Error("nothing may be asked now");
  const token = randomBytes(24).toString("base64url");
  const dir = `tokens/${box.name(c.key)}`;
  for (const n of box.list(dir)) rmSync(box.path(`${dir}/${n}`), { force: true });
  const { sessionId, sessionRef, source, periodStart, periodEnd, facts, window } = input;
  const s: Stored = { projectId: c.ref, sessionId, sessionRef, source, periodStart, periodEnd, ...(facts ? { facts } : {}), ...(window ? { window } : {}), installId: box.who.installId, accountId: box.who.accountId, consentVersion: box.who.consentVersion, key: c.key, rev: c.rev, epoch: at, off: input.off ?? [] };
  box.write(`${dir}/${hash(token)}`, s);
  return token;
}

interface Good {
  box: Box;
  key: string;
  ticket: AskTicket;
}

/** Everything the token was made under still holds: account, install, consent, choice, no pause. */
function check(box: Box, s: Stored | undefined): Good | null {
  const { paths } = box;
  if (!s) return null;
  if (s.installId !== box.who.installId || s.accountId !== box.who.accountId || s.consentVersion !== box.who.consentVersion) return null;
  const c = choiceOf(box, s.key);
  if (!c || c.rev !== s.rev || c.ref !== s.projectId || s.epoch !== epoch(paths.root)) return null;
  if (quiet(paths) || !projectAllowed(box, c) || !chatAllowed(box, s.sessionId)) return null;
  const off = offNames(box);
  if (!off) return null; // a left-out name is not known, so the filter would miss it
  const { key: _k, rev: _r, epoch: _e, off: asked, ...ticket } = s;
  return { box, key: c.key, ticket: { ...ticket, offNames: [...new Set([...asked, ...off])].sort() } };
}

function find(token: string, paths: Paths, take: boolean): Good | null {
  if (typeof token !== "string" || !TOKEN.test(token)) return null;
  const box = Box.open(paths);
  if (!box) return null;
  if (flagOff(paths)) dropOpen(paths.root);
  const h = hash(token);
  for (const dir of box.list("tokens")) {
    const rel = `tokens/${dir}/${h}`;
    if (!take) {
      const s = box.read<Stored>(rel);
      if (s) return check(box, s);
      continue;
    }
    const mine = `${rel}.${randomBytes(6).toString("hex")}.taken.tmp`;
    try {
      renameSync(box.path(rel), box.path(mine)); // atomic: one caller gets it
    } catch {
      continue;
    }
    const s = box.readAs<Stored>(mine, rel);
    rmSync(box.path(mine), { force: true });
    return check(box, s);
  }
  return null;
}

/** The ticket of a token that is good now. It stays unused. */
export function peekToken(token: string, now: number, paths: Paths = defaultPaths()): AskTicket | null {
  return find(token, paths, false)?.ticket ?? null;
}

/** The ticket, once, and only if everything it was made under still holds. */
export function takeToken(token: string, now: number, paths: Paths = defaultPaths()): AskTicket | null {
  const good = find(token, paths, true);
  if (!good) return null;
  reported(good.box, good.key, now);
  return good.ticket;
}

/** How many tokens are open (tests and `status`). */
export function openTokens(paths: Paths): number {
  try {
    const root = join(paths.root, "ask", "tokens");
    return readdirSync(root).flatMap((d) => readdirSync(join(root, d))).length;
  } catch {
    return 0;
  }
}
