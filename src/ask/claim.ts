// The one claim per project for the whole computer: of all chats, exactly one asks, at most once an hour (LLD 4a).
// Claims are numbered files; making the next number is atomic, so nobody needs a lock.
import { rmSync } from "node:fs";
import type { Box } from "../state/store.js";
import type { Source } from "./token.js";

export const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const PAST_DAYS = 30;

export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const dirOf = (box: Box, key: string): string => `claims/${box.name(key)}`;

function latest(box: Box, dir: string): { n: number; at?: number } {
  const n = Math.max(0, ...box.list(dir).flatMap((f) => (/^\d+$/.test(f) ? [Number(f)] : [])));
  return { n, ...(n > 0 ? { at: box.read<{ at: number }>(`${dir}/${n}`)?.at ?? 0 } : {}) };
}

/** Cheap look, before the one claim is tried. A clock set back must not silence a project for longer than an hour. */
export function due(box: Box, key: string, now: number): boolean {
  const { at } = latest(box, dirOf(box, key));
  return at === undefined || Math.abs(now - at) >= HOUR_MS;
}

/** The claim, won by one caller; `since` is the time the project was included. */
export function claim(box: Box, key: string, since: number, now: number): { source: Source; from: number } | undefined {
  const dir = dirOf(box, key);
  const { n, at } = latest(box, dir);
  if (at !== undefined && Math.abs(now - at) < HOUR_MS) return undefined;
  if (!box.create(`${dir}/${n + 1}`, { at: now })) return undefined;
  if (n > 1) rmSync(box.path(`${dir}/${n - 1}`), { force: true }); // two stay, so a slow chat cannot reuse a number
  if (box.create(`${dir}/past`, { at: now })) return { source: "past", from: now - PAST_DAYS * DAY_MS };
  if (at !== undefined && utcDay(at) === utcDay(now)) return { source: "hourly", from: now - HOUR_MS };
  return { source: "daily", from: Math.min(now, box.read<{ at: number }>(`${dir}/reported`)?.at ?? since) };
}

/** An answer came: the next daily question starts from here. */
export function reported(box: Box, key: string, now: number): void {
  box.write(`${dirOf(box, key)}/reported`, { at: now });
}
