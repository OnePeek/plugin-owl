// The project labels on this device (T107 project-label): the name the person sees for each included project. Sealed in
// the Box like the choices (a label is the person's content). A label set on this device (include answer or rename) is
// `pending` until a heartbeat the server answered carried it; every answer's label is adopted unless a newer change on this
// device still waits. Logs never carry a label; records never carry it (project_ref links them).
import type { Box } from "../state/store.js";
import { checkLabel } from "../project/label-local.js";

export interface LabelEntry {
  /** The project folder; stays on the device. */
  root: string;
  label: string;
  /** Device time of the change on this device; set only while it waits to be sent. */
  set_at?: string;
  pending: boolean;
}

const rel = (box: Box, root: string): string => `labels/${box.name(root)}`;

export function labelOf(box: Box, root: string): LabelEntry | undefined {
  const e = box.read<LabelEntry>(rel(box, root));
  return e?.root === root ? e : undefined;
}

/** The person set or changed the label on this device. False: it fails the label rules (the old one stays). */
export function setLabel(box: Box, root: string, raw: string, at: string): boolean {
  const label = checkLabel(raw);
  if (!label) return false;
  box.write(rel(box, root), { root, label, set_at: at, pending: true } satisfies LabelEntry);
  return true;
}

/** Labels set on this device since the last answered heartbeat. */
export function pendingLabels(box: Box): (LabelEntry & { set_at: string })[] {
  return box.readAll<LabelEntry>("labels").all.filter((e): e is LabelEntry & { set_at: string } => e.pending && typeof e.set_at === "string");
}

/**
 * After an answered heartbeat: what it carried is no longer pending (unless changed again meanwhile), and each answered
 * label is adopted where no newer change on this device waits.
 */
export function labelsAnswered(box: Box, sent: { root: string; set_at: string }[], answered: { root: string; label: string }[]): void {
  for (const s of sent) {
    const e = labelOf(box, s.root);
    if (e?.pending && e.set_at === s.set_at) box.write(rel(box, s.root), { root: e.root, label: e.label, pending: false } satisfies LabelEntry);
  }
  for (const a of answered) {
    const label = checkLabel(a.label);
    const e = labelOf(box, a.root);
    if (!label || e?.pending || e?.label === label) continue;
    box.write(rel(box, a.root), { root: a.root, label, pending: false } satisfies LabelEntry);
  }
}
