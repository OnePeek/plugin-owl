// What Owl notes about one chat, from its own hook events only: the folders it visited, when, and finished turns.
// One small file or one appended line per fact, so parallel hooks of a chat need no lock.
import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import type { Box } from "../state/store.js";
import type { Project } from "../project/key.js";
import { visitAllowed } from "../project/choices.js";

export interface Facts {
  started_at_device: string;
  ended_at_device: string;
  turn_count: number;
  model_id?: string;
}

const KEEP_MS = 30 * 86_400_000;
const MODEL = /^[A-Za-z0-9._:-]{1,64}$/;

export const sessionDir = (box: Box, sessionId: string): string => `sessions/${box.name(`chat:${sessionId}`)}`;

/** `p` undefined: the home folder or an unclear one, which is off; the chat stays marked. */
export function noteVisit(box: Box, sessionId: string, p: Project | undefined): void {
  const dir = sessionDir(box, sessionId);
  if (!p) box.create(`${dir}/off`, {});
  else box.create(`${dir}/v-${box.name(p.key)}`, { key: p.key, path: p.path });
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
  return names.filter((n) => n.startsWith("v-")).every((n) => {
    const v = box.read<{ key: string; path: string }>(`${dir}/${n}`);
    return v !== undefined && visitAllowed(box, v);
  });
}

/** `session_ref` of the contract: random, never the tool's own id. */
export function chatRef(box: Box, sessionId: string): string {
  const rel = `${sessionDir(box, sessionId)}/ref`;
  box.create(rel, randomUUID());
  return box.read<string>(rel) ?? randomUUID();
}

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

/** Old chats go; a chat that opens again starts a new note. */
export function sweepChats(box: Box, now: number): void {
  for (const n of box.list("sessions")) {
    const f = box.path(`sessions/${n}`);
    try {
      if (now - statSync(f).mtimeMs > KEEP_MS) rmSync(f, { recursive: true, force: true });
    } catch {
      // gone already
    }
  }
}
