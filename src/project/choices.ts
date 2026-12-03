// The person's choice for each project. Every project starts off (AIP-C1). A choice is made only by the person: in the
// question box or on the choices page. Names and paths are sealed and never leave this computer.
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { projectKey, readState, tokenDir, type Box } from "../state/store.js";
import { ancestors, folderKey, plainName, type Project } from "./key.js";

export interface Choice extends Project {
  /** `project_ref` of the contract: random. */
  ref: string;
  included: boolean;
  /** False: the box was dismissed or got a free answer. It counts as no, and no record says so. */
  answered: boolean;
  at: number;
  /** New with every choice: a token opened under an earlier choice is void. */
  rev: string;
}

const rel = (box: Box, key: string): string => `choices/${box.name(key)}`;

export function choiceOf(box: Box, key: string): Choice | undefined {
  return box.read<Choice>(rel(box, key));
}

export function allChoices(box: Box): Choice[] {
  return box.list("choices").flatMap((n) => box.read<Choice>(`choices/${n}`) ?? []);
}

export function setChoice(box: Box, p: Project, included: boolean, now: number, answered = true): Choice {
  const old = choiceOf(box, p.key);
  const c: Choice = { key: p.key, name: p.name, path: p.path, kind: p.kind, ref: old?.ref ?? randomUUID(), included, answered, at: now, rev: randomUUID() };
  box.write(rel(box, p.key), c);
  if (old) rmSync(box.path(sentMark(box, old.rev)), { force: true });
  if (!included) rmSync(join(tokenDir(box.paths.root), box.name(p.key)), { recursive: true, force: true });
  return c;
}

/** Yes in the box: only while there is no choice at all, so a No made at the same moment stays. False: there was one. */
export function firstYes(box: Box, p: Project, now: number): boolean {
  const c: Choice = { key: p.key, name: p.name, path: p.path, kind: p.kind, ref: randomUUID(), included: true, answered: true, at: now, rev: randomUUID() };
  return box.create(rel(box, p.key), c);
}

/** Apart from the choice, one per `rev`: marking one as sent never writes a choice. */
const sentMark = (box: Box, rev: string): string => `choices-sent/${box.name(rev)}`;

/** Choices the helper still has to report (`project_choice`); a dismissed box is none. */
export function unsentChoices(box: Box): Choice[] {
  return allChoices(box).filter((c) => c.answered && !existsSync(box.path(sentMark(box, c.rev))));
}

/** Only if the person has not chosen again since. */
export function markChoiceSent(box: Box, sent: Pick<Choice, "key" | "rev">): void {
  if (choiceOf(box, sent.key)?.rev === sent.rev) box.create(sentMark(box, sent.rev), {});
}

/** Everything that is off now: choices by their `rev`, folders off here by their key. No folder can be read from it. */
export function offNow(box: Box): string[] {
  const { projects } = readState(box.paths.stateFile);
  return [...allChoices(box).filter((c) => !c.included).map((c) => c.rev), ...Object.keys(projects).filter((k) => projects[k] !== "on")].sort();
}

/** `/onepeek-off --here` or pause, for this folder or one it is in. */
export function folderOff(stateFile: string, path: string): boolean {
  const { projects } = readState(stateFile);
  return Object.keys(projects).length > 0 && ancestors(path).some((p) => (projects[projectKey(p)] ?? "on") !== "on");
}

/** A project a chat was in, and the very folders. */
export interface Visit extends Pick<Project, "key" | "path"> {
  places: string[];
}

/** May a chat that was in this folder be asked? Its own choice wins; without one, an included folder around it counts. */
export function visitAllowed(box: Box, v: Visit): boolean {
  if ([v.path, ...v.places].some((p) => folderOff(box.paths.stateFile, p))) return false;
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
  const all = allChoices(box);
  const off = all.filter((c) => !c.included && (inside === undefined || c.path.startsWith(`${inside}/`))).map((c) => c.name);
  const around = inside === undefined ? all.filter((c) => c.included).map((c) => c.path) : [inside];
  return [...new Set([...off, ...around.flatMap((p) => offHereInside(box, p))])].sort();
}

const DEPTH = 4;
const MOST = 3000;

/** Names of folders in `path` that are off here, and of the repositories in those. Only keys are kept, so it looks (names only). */
function offHereInside(box: Box, path: string): string[] {
  const { projects } = readState(box.paths.stateFile);
  if (!Object.values(projects).some((m) => m !== "on")) return [];
  const out: string[] = [];
  let seen = 0;
  let folders = [{ dir: path, off: false }];
  for (let d = 0; d < DEPTH && folders.length > 0; d++) {
    const next: typeof folders = [];
    for (const { dir, off } of folders) {
      let names: string[] = [];
      try {
        names = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== ".git" && e.name !== "node_modules").map((e) => e.name);
      } catch {
        // not readable: nothing to name
      }
      for (const n of names) {
        if (++seen > MOST) return out;
        const p = join(dir, n);
        const here = (projects[projectKey(p)] ?? "on") !== "on";
        if (here || (off && existsSync(join(p, ".git")))) out.push(plainName(basename(p).replace(/\.git$/, "")));
        next.push({ dir: p, off: off || here });
      }
    }
    folders = next;
  }
  return out;
}
