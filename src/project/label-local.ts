// MERGE WITH P2: a small local copy of the project label rules (T107 project-label docs section) for the helper side.
// When P2's src/project/label.ts lands, this file goes and its callers import that one.
// Rules (device checks, server checks again): 1 to 60 characters after trimming; no control characters; no `/`, `\`
// or `://`; not only dots.

export const LABEL_MAX = 60;

/** The trimmed label when it passes the rules, else undefined. */
export function checkLabel(raw: string): string | undefined {
  const s = raw.trim();
  const chars = [...s];
  if (chars.length < 1 || chars.length > LABEL_MAX) return undefined;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(s)) return undefined;
  if (s.includes("/") || s.includes("\\")) return undefined; // also rules out `://`
  if (/^\.+$/.test(s)) return undefined;
  return s;
}

/** The default label: the folder's base name trimmed to 60 characters, else `Project <n>` (n = included projects + 1). */
export function defaultLabel(folderName: string, included: number): string {
  const cut = [...folderName.trim()].slice(0, LABEL_MAX).join("");
  return checkLabel(cut) ?? `Project ${included + 1}`;
}
