// Owl's own copy of the hourly items (LLD section 4c "Background run"; storage table: encrypted, 7 days). Written when an
// hourly draft goes into the spool; the daily run of the same project reads the items of its window as "already reported",
// so a daily adds only what the hourly reports missed. Sealed in the store like every other text; keyed by the choice's
// own ref (the keyed project ref needs the project key, which only the helper holds).
import { rmSync } from "node:fs";
import type { Box } from "../state/store.js";

/** Kept as long as an item may wait for review: a daily window never reaches further back than this. */
export const REPORTED_KEEP_MS = 7 * 24 * 60 * 60_000;

const DIR = "reported";

interface Entry {
  /** The choice's ref of the project. */
  ref: string;
  /** Start of the hourly period (its clock hour), ms. */
  at: number;
  texts: string[];
}

const rel = (box: Box, id: string): string => `${DIR}/${box.name(`reported:${id}`)}`;

/** One hourly draft's item texts; the same id twice writes once. Entries past the keep time go. */
export function keepReported(box: Box, id: string, ref: string, at: number, texts: readonly string[], now: number): void {
  if (texts.length > 0) box.write(rel(box, id), { ref, at, texts: [...texts] } satisfies Entry);
  for (const f of box.list(DIR)) {
    const e = box.read<Entry>(`${DIR}/${f}`);
    if (!e || now - e.at > REPORTED_KEEP_MS) rmSync(box.path(`${DIR}/${f}`), { force: true });
  }
}

/** The project's hourly item texts whose hour starts inside [from, to) (ISO times), oldest first. */
export function reportedFor(box: Box, ref: string, from: string, to: string): string[] {
  const a = Date.parse(from);
  const b = Date.parse(to);
  return box
    .readAll<Entry>(DIR)
    .all.filter((e) => e.ref === ref && e.at >= a && e.at < b)
    .sort((x, y) => x.at - y.at)
    .flatMap((e) => e.texts);
}
