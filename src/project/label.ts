// The project label (LLD 4c "Project label"; decisions 700 and 704): the name the person sees for an included project and
// may change. It is the only name that reaches the server, in the heartbeat; never in a record, a log, an event or a metric.
// Paths, remote URLs and repository hosts never leave the device.

export const LABEL_MAX = 60;

/**
 * The label rules (the device checks; the server checks again and refuses with 422 `invalid_label`): 1 to 60 characters
 * after trimming; no control characters; no `/`, `\` or `://`; not only dots. Undefined: the name fails a rule.
 */
export function checkLabel(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const s = raw.trim();
  const n = [...s].length;
  if (n < 1 || n > LABEL_MAX) return undefined;
  if (/\p{Cc}/u.test(s)) return undefined;
  if (s.includes("/") || s.includes("\\") || s.includes("://")) return undefined;
  if (/^\.+$/.test(s)) return undefined;
  return s;
}

/**
 * The default label: the base name of the project folder (the git top-level folder), trimmed to 60 characters; if that
 * fails the rules, `Project <n>` with n = the person's included projects + 1.
 */
export function defaultLabel(folderName: string, included: number | (() => number)): string {
  const trimmed = [...folderName.trim()].slice(0, LABEL_MAX).join("");
  return checkLabel(trimmed) ?? `Project ${(typeof included === "number" ? included : included()) + 1}`; // counted only when needed
}

/** The one line when a typed name fails the rules (the default stays). */
export const labelKept = (label: string): string => `OnePeek Owl: that name cannot be used, so this project is called ${label}. To change it, run /onepeek-projects.`;
