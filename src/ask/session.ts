// What Owl notes about one chat, from its own hook events only: the folders it visited, when, and finished turns.
// One small file or one appended line per fact, so parallel hooks of a chat need no lock.
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Box } from "../state/store.js";
import type { Project } from "../project/key.js";
import { offNow, visitAllowed, type Visit } from "../project/choices.js";

export interface Facts {
  started_at_device: string;
  ended_at_device: string;
  turn_count: number;
  model_id?: string;
}

const DAY_MS = 86_400_000;
const KEEP_MS = 30 * DAY_MS;
const MODEL = /^[A-Za-z0-9._:-]{1,64}$/;

export const sessionDir = (box: Box, sessionId: string): string => `sessions/${box.name(`chat:${sessionId}`)}`;

/** `p` undefined: the home folder or an unclear one, which is off; the chat stays marked. */
export function noteVisit(box: Box, sessionId: string, p: Project | undefined, places: string[]): void {
  const dir = sessionDir(box, sessionId);
  if (!p) box.create(`${dir}/off`, {});
  else box.create(visitName(box, dir, p, places), { key: p.key, path: p.path, places } satisfies Visit);
}

const visitName = (box: Box, dir: string, p: Project, places: string[]): string => `${dir}/v-${box.name(JSON.stringify([p.key, ...places]))}`;

/**
 * For a prompt, and while Owl is quiet: no folder is saved (AIP-C4). A folder that is off leaves only the mark that the chat
 * is silent. An allowed one leaves what is off right now; anything turned off later could be that folder, so it silences too.
 */
export function notePassing(box: Box, sessionId: string, p: Project | undefined, places: string[]): void {
  const dir = sessionDir(box, sessionId);
  if (p && existsSync(box.path(visitName(box, dir, p, places)))) return; // noted before, by another event
  if (!p || !visitAllowed(box, { key: p.key, path: p.path, places })) return void box.create(`${dir}/off`, {});
  const off = offNow(box);
  box.create(`${dir}/p-${box.name(JSON.stringify(off))}`, off);
}

/** Times and turns: only for a chat in an included project. */
export function noteTime(box: Box, sessionId: string, now: number, turn: boolean, model?: unknown): void {
  const dir = sessionDir(box, sessionId);
  mkdirSync(box.path(dir), { recursive: true, mode: 0o700 });
  appendFileSync(box.path(`${dir}/times`), `${turn ? "t" : "e"} ${now}\n`, { mode: 0o600 });
  if (typeof model === "string" && MODEL.test(model)) box.write(`${dir}/model`, model);
}

/** False when any folder the chat visited is off. */
export function chatAllowed(box: Box, sessionId: string): boolean {
  const dir = sessionDir(box, sessionId);
  const names = box.list(dir);
  if (names.includes("off")) return false;
  const now = offNow(box);
  return names.every((n) => {
    if (n.startsWith("p-")) {
      const then = box.read<string[]>(`${dir}/${n}`);
      return then !== undefined && now.every((x) => then.includes(x));
    }
    if (!n.startsWith("v-")) return true;
    const v = box.read<Visit>(`${dir}/${n}`);
    return v !== undefined && visitAllowed(box, v);
  });
}

/** `session_ref` of the contract: random, never the tool's own id. */
export function chatRef(box: Box, sessionId: string): string {
  const rel = `${sessionDir(box, sessionId)}/ref`;
  box.create(rel, randomUUID());
  return box.read<string>(rel) ?? randomUUID();
}

/** The chat's noted times, `turn`: a finished turn (Stop). None when nothing was noted. */
function times(box: Box, sessionId: string): { turn: boolean; ms: number }[] {
  try {
    return readFileSync(box.path(`${sessionDir(box, sessionId)}/times`), "utf8")
      .split("\n")
      .map((l) => ({ turn: l.startsWith("t "), ms: Number(l.slice(2)) }))
      .filter((x) => x.ms > 0);
  } catch {
    return [];
  }
}

/** The first event this chat noted in an included project. */
export function chatStart(box: Box, sessionId: string): number | undefined {
  const all = times(box, sessionId);
  return all.length > 0 ? Math.min(...all.map((x) => x.ms)) : undefined;
}

/** The times of the chat's finished turns. */
export const turnsOf = (box: Box, sessionId: string): number[] => times(box, sessionId).filter((x) => x.turn).map((x) => x.ms);

export function facts(box: Box, sessionId: string, from: number, to: number): Facts | undefined {
  const dir = sessionDir(box, sessionId);
  let lines: string[];
  try {
    lines = readFileSync(box.path(`${dir}/times`), "utf8").split("\n");
  } catch {
    return undefined;
  }
  const at = lines.map((l) => ({ turn: l.startsWith("t "), ms: Number(l.slice(2)) })).filter((x) => x.ms > 0 && x.ms >= from && x.ms <= to);
  if (at.length === 0) return undefined;
  const ms = at.map((x) => x.ms);
  const model = box.read<string>(`${dir}/model`);
  const iso = (n: number): string => new Date(n).toISOString();
  return { started_at_device: iso(Math.min(...ms)), ended_at_device: iso(Math.max(...ms)), turn_count: at.filter((x) => x.turn).length, ...(model ? { model_id: model } : {}) };
}

/** Times not needed any more go, once a day. Where a chat was stays until disconnect: a chat can open again at any time. */
export function sweepChats(box: Box, now: number): void {
  const last = box.path("swept");
  try {
    if (now - statSync(last).mtimeMs < DAY_MS) return;
  } catch {
    // never swept
  }
  box.write("swept", {});
  for (const n of box.list("sessions")) {
    const dir = box.path(`sessions/${n}`);
    try {
      if (now - statSync(join(dir, "times")).mtimeMs > KEEP_MS) for (const f of ["times", "model"]) rmSync(join(dir, f), { force: true });
    } catch {
      // no times
    }
  }
}
