// The person's choice for each project. Every project starts off (AIP-C1). A choice is made only by the person: in the
// question box or on the choices page. Names and paths are sealed and never leave this computer.
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { dirname } from "node:path";
import { join } from "node:path";
import { projectKey, readState, tokenDir, type Box } from "../state/store.js";
import { folderKey, type Project } from "./key.js";

export interface Choice extends Project {
  /** `project_ref` of the contract: random. */
  ref: string;
  included: boolean;
  /** False: the box was dismissed or got a free answer. It counts as no, and no record says so. */
  answered: boolean;
  at: number;
  /** New with every choice: a token opened under an earlier choice is void. */
  rev: string;
  sent: boolean;
}

const rel = (box: Box, key: string): string => `projects/${box.name(key)}`;

export function choiceOf(box: Box, key: string): Choice | undefined {
  return box.read<Choice>(rel(box, key));
}

export function allChoices(box: Box): Choice[] {
  return box.list("projects").flatMap((n) => box.read<Choice>(`projects/${n}`) ?? []);
}

export function setChoice(box: Box, p: Project, included: boolean, now: number, answered = true): Choice {
  const old = choiceOf(box, p.key);
  const c: Choice = { key: p.key, name: p.name, path: p.path, kind: p.kind, ref: old?.ref ?? randomUUID(), included, answered, at: now, rev: randomUUID(), sent: false };
  box.write(rel(box, p.key), c);
  if (!included) rmSync(join(tokenDir(box.paths.root), box.name(p.key)), { recursive: true, force: true });
  return c;
}

/** Choices the helper still has to report (`project_choice`); a dismissed box is none. */
export function unsentChoices(box: Box): Choice[] {
  return allChoices(box).filter((c) => c.answered && !c.sent);
}

/** Only if the person has not chosen again since. */
export function markChoiceSent(box: Box, sent: Pick<Choice, "key" | "rev">): void {
  const c = choiceOf(box, sent.key);
  if (c && c.rev === sent.rev) box.write(rel(box, c.key), { ...c, sent: true });
}

function ancestors(path: string): string[] {
  const out = [path];
  for (let p = path; dirname(p) !== p; ) out.push((p = dirname(p)));
  return out;
}

/** `/onepeek-off --here` or pause, for this folder or one it is in. */
export function folderOff(stateFile: string, path: string): boolean {
  const { projects } = readState(stateFile);
  return Object.keys(projects).length > 0 && ancestors(path).some((p) => (projects[projectKey(p)] ?? "on") !== "on");
}

/** May a chat that was in this folder be asked? Its own choice wins; without one, an included folder around it counts. */
export function visitAllowed(box: Box, v: Pick<Project, "key" | "path">): boolean {
  if (folderOff(box.paths.stateFile, v.path)) return false;
  const own = choiceOf(box, v.key);
  if (own) return own.included;
  for (const p of ancestors(v.path).slice(1)) {
    const c = choiceOf(box, folderKey(p));
    if (c) return c.included;
  }
  return false;
}

/** May work in this project be asked about? Only the person's own yes to this very project counts. */
export function projectAllowed(box: Box, p: Pick<Project, "key" | "path">): boolean {
  return choiceOf(box, p.key)?.included === true && !folderOff(box.paths.stateFile, p.path);
}

/** Names of left-out projects, for the question and the device filter. `inside`: only those in that folder. */
export function offNames(box: Box, inside?: string): string[] {
  const off = allChoices(box).filter((c) => !c.included && (inside === undefined || c.path.startsWith(`${inside}/`)));
  return [...new Set(off.map((c) => c.name))].sort();
}
