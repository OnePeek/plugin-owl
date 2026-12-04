// The person's choice for each project. Every project starts off (AIP-C1). A choice is made only by the person: in the
// question box or on the choices page. Names and paths are sealed and never leave this computer.
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, rmSync, truncateSync } from "node:fs";
import { basename, join } from "node:path";
import type { Paths } from "../paths.js";
import { Box, modeOf, projectKey, readState, REST, saveOrder, tokenDir, type Mode, type State } from "../state/store.js";
import { checkLabel, defaultLabel } from "./label.js";
import { ancestors, folderKey, placesOf, plainName, projectOf, type Project } from "./key.js";

export interface Choice extends Project {
  /** `project_ref` of the contract: random. */
  ref: string;
  included: boolean;
  /** False: the box was dismissed or got a free answer. It counts as no, and no record says so. */
  answered: boolean;
  at: number;
  /** New with every choice: a token opened under an earlier choice is void. */
  rev: string;
  /** Stays the same while the answer stays Yes; new with a Yes after a No. */
  yes?: string;
  /** The project label (LLD 4c): set with the Yes, changed by a rename; the server's copy wins once the heartbeat brings it. */
  label?: string;
  /** Set when the person set or changed the label on this device and the heartbeat has not carried it yet. */
  label_set_at?: number;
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
  const c: Choice = { key: p.key, name: p.name, path: p.path, kind: p.kind, ref: old?.ref ?? randomUUID(), included, answered, at: now, rev: randomUUID(), ...(included ? { yes: old?.included ? yesOf(old) : randomUUID() } : {}), ...(old?.label ? { label: old.label } : {}), ...(old?.label_set_at ? { label_set_at: old.label_set_at } : {}) };
  box.write(rel(box, p.key), c);
  if (old) rmSync(box.path(sentMark(box, old.rev)), { force: true });
  if (!included) rmSync(join(tokenDir(box.paths.root), box.name(p.key)), { recursive: true, force: true });
  return c;
}

/** Which Yes this is. Work saved under one Yes is not sent under a later one. */
export const yesOf = (c: Choice): string => c.yes ?? c.rev;

/** Yes in the box: only while there is no choice at all, so a No made at the same moment stays. False: there was one. */
export function firstYes(box: Box, p: Project, now: number, label?: string): boolean {
  const c: Choice = { key: p.key, name: p.name, path: p.path, kind: p.kind, ref: randomUUID(), included: true, answered: true, at: now, rev: randomUUID(), yes: randomUUID(), ...(label ? { label, label_set_at: now } : {}) };
  return box.create(rel(box, p.key), c);
}

/** Is there a Yes, or anything that could be one and cannot be read now? */
export function yesMayStand(box: Box, key: string): boolean {
  const c = choiceOf(box, key);
  if (c) return c.included;
  try {
    lstatSync(box.path(rel(box, key)));
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/** A No that cannot be saved: the Yes goes without any new data, for this project only. False: it may still stand. */
export function voidYes(box: Box, key: string): boolean {
  const file = box.path(rel(box, key));
  try {
    rmSync(file, { force: true });
  } catch {
    try {
      truncateSync(file); // the folder cannot be written, but its file may be: empty is no choice
      return true;
    } catch {
      // told by the caller
    }
  }
  return !yesMayStand(box, key);
}

/** A No that could not be saved: the Yes is removed, and what waits is ordered deleted. False: the Yes may still stand. */
export function endYes(box: Box, key: string, ref: string | undefined): boolean {
  const gone = voidYes(box, key);
  try {
    if (ref) saveOrder(box.paths, { installId: box.who.installId, accountId: box.who.accountId, reason: "project_off", projects: [ref] });
  } catch {
    // without the Yes its work is not sent
  }
  return gone;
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

/** `/onepeek-owl:off here` or pause, for this folder or one it is in. */
export function folderOff(stateFile: string, path: string): boolean {
  return stopsFolder(readState(stateFile), path);
}

export function stopsFolder({ projects }: State, path: string): boolean {
  if (Object.keys(projects).length === 0) return false;
  const named = ancestors(path).flatMap((p) => projects[projectKey(p)] ?? []);
  return named.length > 0 ? named.some((m) => m !== "on") : modeOf(projects, REST) !== "on";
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

/** A folder that is off here. Sealed, and only after sign-in; `state.json` has no more than its key. */
interface Here {
  name: string;
  path: string;
  /** The project it was in. */
  project?: string;
}

const hereRel = (box: Box, key: string): string => `here/${box.name(key)}`;

/** After damage: the folders whose names were saved with their stop are stopped by name again. */
export function recallHere(paths: Paths, state: State): void {
  for (const h of Box.open(paths)?.readAll<Here>("here").all ?? []) for (const p of placesOf(h.path)) if (state.projects[projectKey(p)] !== "on") state.projects[projectKey(p)] ??= "off";
}

/** `--here`: for the folder as it was given and for the real one. Off saves the name, on forgets it. */
export function setHere(paths: Paths, state: State, cwd: string, mode: Mode): void {
  const box = Box.open(paths);
  const places = placesOf(cwd);
  const path = places[0] ?? cwd;
  if (mode !== "on") {
    const project = projectOf(cwd)?.key;
    for (const p of places) {
      box?.write(hereRel(box, projectKey(p)), { name: plainName(basename(p)), path, ...(project ? { project } : {}) } satisfies Here); // before the mark
      state.projects[projectKey(p)] = mode;
    }
    return;
  }
  const also = box ? Object.keys(state.projects).filter((k) => box.read<Here>(hereRel(box, k))?.path === path) : []; // set by another way to this folder
  for (const k of [...places.map(projectKey), ...also]) {
    if (state.projects[REST]) state.projects[k] = "on";
    else delete state.projects[k];
    if (box) rmSync(box.path(hereRel(box, k)), { force: true });
  }
}

/**
 * Names of left-out projects, for the question and the device filter. Undefined: one of them is not known, so stay silent.
 * `of`: only what is in this project, or in one of these folders of it. Without it every name counts, and the folders that are
 * off in an included project are looked through for repositories.
 */
export function offNames(box: Box, of?: { key: string; folders: string[] }): string[] | undefined {
  const all = allChoices(box);
  const yes = all.filter((c) => c.included);
  const folders = of?.folders ?? yes.map((c) => c.path);
  const keys = of ? [of.key] : yes.map((c) => c.key);
  const inside = (path: string): boolean => folders.some((f) => path.startsWith(`${f}/`));
  const out = new Set(all.filter((c) => !c.included && (!of || inside(c.path))).map((c) => c.name));
  const { projects } = readState(box.paths.stateFile);
  const look = new Set<string>();
  const stopped: Here[] = [];
  for (const k of Object.keys(projects).filter((x) => x !== REST && projects[x] !== "on")) {
    const h = box.read<Here>(hereRel(box, k));
    if (!h) return undefined; // set before sign-in, for another account or by an older build: it could be anywhere
    stopped.push(h);
  }
  if (projects[REST]) {
    const { all: saved, sure } = box.readAll<Here>("here");
    if (!sure || !box.readAll("choices").sure) return undefined;
    stopped.push(...saved);
    // which projects were stopped is not known, so every one that is not on again is left out
    for (const c of all) if (c.included && (!of || inside(c.path)) && stopsFolder({ global: "on", projects, notice_shown: true }, c.path)) out.add(c.name);
  }
  for (const h of stopped) {
    const near = inside(h.path) || keys.includes(h.project ?? "");
    if (of && !near) continue;
    out.add(h.name).add(plainName(basename(h.path).replace(/\.git$/, "")));
    if (near) look.add(h.path);
  }
  const repos = reposBelow([...look]);
  if (!repos) return undefined;
  for (const n of repos) out.add(n);
  return [...out].sort();
}

const MOST = 3000;

/** Names of the repositories in these folders, however deep. Undefined: too many folders, or one that cannot be read. */
function reposBelow(todo: string[]): string[] | undefined {
  const out: string[] = [];
  let seen = 0;
  for (let dir = todo.pop(); dir !== undefined; dir = todo.pop()) {
    try {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (!e.isDirectory() || e.name === ".git" || e.name === "node_modules") continue;
        if (++seen > MOST) return undefined;
        const p = join(dir, e.name);
        if (existsSync(join(p, ".git"))) out.push(plainName(e.name.replace(/\.git$/, "")));
        todo.push(p);
      }
    } catch (e) {
      if (!["ENOENT", "ENOTDIR"].includes(String((e as NodeJS.ErrnoException).code))) return undefined; // gone: nothing to name
    }
  }
  return out;
}

/** The label shown for a choice: the one set or synced, or the default (LLD 4c "Project label"). */
export const shownLabel = (c: Pick<Choice, "label" | "name" | "path">): string => c.label ?? defaultLabel(basename(c.path).replace(/\.git$/, "") || c.name, 0);

/** Renames an included project (`/onepeek-owl:projects`). False: no such included project, or the name fails the label rules. */
export function renameChoice(box: Box, key: string, label: string, now: number): boolean {
  const old = choiceOf(box, key);
  const ok = checkLabel(label);
  if (!old?.included || !ok) return false;
  box.write(rel(box, key), { ...old, label: ok, label_set_at: now } satisfies Choice);
  return true;
}

/** The ISO form of a label's change time, as the heartbeat carries it (`label_set_at`). */
const setAtIso = (ms: number): string => new Date(ms).toISOString();

/** Labels the person set or changed on this device that no answered heartbeat has carried yet (folder, label, change time). */
export function pendingLabels(box: Box): { root: string; label: string; set_at: string }[] {
  return allChoices(box).flatMap((c) => (c.included && c.label !== undefined && c.label_set_at !== undefined ? [{ root: c.path, label: c.label, set_at: setAtIso(c.label_set_at) }] : []));
}

/**
 * After an answered heartbeat: a label it carried is no longer pending (unless changed again meanwhile), and each answered
 * label is adopted where no newer change on this device waits. A choice changed since it was read (new `rev`) is left alone,
 * so a No made at the same moment is never undone.
 */
export function labelsAnswered(box: Box, sent: { root: string; set_at: string }[], answered: { root: string; label: string }[]): void {
  const byRoot = (root: string): Choice | undefined => allChoices(box).find((c) => c.included && c.path === root);
  const update = (old: Choice, next: Choice): void => {
    const now = choiceOf(box, old.key);
    if (now?.rev === old.rev && now.label === old.label && now.label_set_at === old.label_set_at) box.write(rel(box, old.key), next);
  };
  for (const s of sent) {
    const c = byRoot(s.root);
    if (c?.label_set_at !== undefined && setAtIso(c.label_set_at) === s.set_at) {
      const { label_set_at: _sent, ...rest } = c;
      update(c, rest);
    }
  }
  for (const a of answered) {
    const label = checkLabel(a.label);
    const c = byRoot(a.root);
    if (!label || !c || c.label_set_at !== undefined || c.label === label) continue;
    update(c, { ...c, label });
  }
}
