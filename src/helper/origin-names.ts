// The names an origin URL gives (LLD 4e "Private names"). Helper side only: the save tool loads none of this (it reads the
// sealed names through src/clean/learned.ts).
import { usable } from "../clean/learned.js";
import { TECH } from "../clean/tech.js";
import { normaliseOrigin } from "../jobs/id.js";

/**
 * The owner (each part of it) and the repository of an origin URL, host left out: `git@github.com:brightcart/ledgerwise.git`
 * gives brightcart and ledgerwise. A public technology name is left out: someone who works on the React repository still
 * writes about React.
 */
export function originNames(url: string | undefined): string[] {
  if (!url) return [];
  const parts = normaliseOrigin(url).split("/").slice(1);
  return [...new Set(parts.filter((p) => usable(p) && !TECH.has(p.toLowerCase())))].slice(0, 8);
}
