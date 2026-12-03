// A save tool on a throwaway folder: a fake token list (the real one is src/ask/token.ts) and invented answers only.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NO_V3_NAMES, type V3Names } from "../../src/clean/v3.js";
import { Drafts } from "../../src/insight/drafts.js";
import type { SaveDeps } from "../../src/insight/save.js";
import type { AskTicket, Owner } from "../../src/insight/types.js";

export const OWNER: Owner = { installId: "install-1", accountId: "account-1" };
export const T0 = Date.parse("2026-11-20T10:00:00Z");
export const DAY = 24 * 3_600_000;
export const KEY = Buffer.alloc(32, 7);
export const GOOD = "Split the import job into small steps so one bad row no longer stops the rest.";

export function ticket(over: Partial<AskTicket> = {}): AskTicket {
  return { projectId: "project-1", sessionId: "session-1", source: "hourly", periodStart: "2026-11-20", periodEnd: "2026-11-20", ...OWNER, expiresAt: T0 + DAY * 90, ...over };
}

export interface Rig extends SaveDeps {
  tokens: Map<string, AskTicket>;
  clock: { now: number };
  signedIn: { owner: Owner | null };
  off: Set<string>;
  names: { v: V3Names };
  dir: string;
}

export function rig(): Rig {
  const dir = join(mkdtempSync(join(tmpdir(), "owl-save-")), "insight");
  const tokens = new Map<string, AskTicket>();
  const clock = { now: T0 };
  const signedIn: { owner: Owner | null } = { owner: OWNER };
  const off = new Set<string>();
  const names = { v: NO_V3_NAMES };
  return {
    dir, tokens, clock, signedIn, off, names,
    drafts: new Drafts(dir, async () => KEY),
    now: () => clock.now,
    peekToken: (t, now) => {
      const k = tokens.get(t);
      return k && now < k.expiresAt ? k : null;
    },
    takeToken: (t, now) => {
      const k = tokens.get(t);
      tokens.delete(t);
      return k && now < k.expiresAt ? k : null;
    },
    owner: async () => signedIn.owner,
    project: async (p) => ({ allowed: !off.has(p), names: names.v }),
  };
}

export function answer(token: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { token, items: [{ topic: "highlight", text: GOOD, ask_user: false }], skills: ["Python"], commit_ids: [], ...over };
}
export const doubt = (text: string, topic = "quality"): Record<string, unknown> => ({ topic, text, ask_user: true });
