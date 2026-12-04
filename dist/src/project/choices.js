// The person's choice for each project. Every project starts off (AIP-C1). A choice is made only by the person: in the
// question box or on the choices page. Names and paths are sealed and never leave this computer.
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, rmSync, truncateSync } from "node:fs";
import { basename, join } from "node:path";
import { Box, modeOf, projectKey, readState, REST, saveOrder, tokenDir } from "../state/store.js";
import { checkLabel, defaultLabel } from "./label.js";
import { ancestors, folderKey, placesOf, plainName, projectOf } from "./key.js";
const rel = (box, key) => `choices/${box.name(key)}`;
export function choiceOf(box, key) {
    return box.read(rel(box, key));
}
export function allChoices(box) {
    return box.list("choices").flatMap((n) => box.read(`choices/${n}`) ?? []);
}
export function setChoice(box, p, included, now, answered = true) {
    const old = choiceOf(box, p.key);
    const c = { key: p.key, name: p.name, path: p.path, kind: p.kind, ref: old?.ref ?? randomUUID(), included, answered, at: now, rev: randomUUID(), ...(included ? { yes: old?.included ? yesOf(old) : randomUUID() } : {}), ...(old?.label ? { label: old.label } : {}), ...(old?.label_set_at ? { label_set_at: old.label_set_at } : {}) };
    box.write(rel(box, p.key), c);
    if (old)
        rmSync(box.path(sentMark(box, old.rev)), { force: true });
    if (!included)
        rmSync(join(tokenDir(box.paths.root), box.name(p.key)), { recursive: true, force: true });
    return c;
}
/** Which Yes this is. Work saved under one Yes is not sent under a later one. */
export const yesOf = (c) => c.yes ?? c.rev;
/** Yes in the box: only while there is no choice at all, so a No made at the same moment stays. False: there was one. */
export function firstYes(box, p, now, label) {
    const c = { key: p.key, name: p.name, path: p.path, kind: p.kind, ref: randomUUID(), included: true, answered: true, at: now, rev: randomUUID(), yes: randomUUID(), ...(label ? { label, label_set_at: now } : {}) };
    return box.create(rel(box, p.key), c);
}
/** Is there a Yes, or anything that could be one and cannot be read now? */
export function yesMayStand(box, key) {
    const c = choiceOf(box, key);
    if (c)
        return c.included;
    try {
        lstatSync(box.path(rel(box, key)));
        return true;
    }
    catch (e) {
        return e.code !== "ENOENT";
    }
}
/** A No that cannot be saved: the Yes goes without any new data, for this project only. False: it may still stand. */
export function voidYes(box, key) {
    const file = box.path(rel(box, key));
    try {
        rmSync(file, { force: true });
    }
    catch {
        try {
            truncateSync(file); // the folder cannot be written, but its file may be: empty is no choice
            return true;
        }
        catch {
            // told by the caller
        }
    }
    return !yesMayStand(box, key);
}
/** A No that could not be saved: the Yes is removed, and what waits is ordered deleted. False: the Yes may still stand. */
export function endYes(box, key, ref) {
    const gone = voidYes(box, key);
    try {
        if (ref)
            saveOrder(box.paths, { installId: box.who.installId, accountId: box.who.accountId, reason: "project_off", projects: [ref] });
    }
    catch {
        // without the Yes its work is not sent
    }
    return gone;
}
/** Apart from the choice, one per `rev`: marking one as sent never writes a choice. */
const sentMark = (box, rev) => `choices-sent/${box.name(rev)}`;
/** Choices the helper still has to report (`project_choice`); a dismissed box is none. */
export function unsentChoices(box) {
    return allChoices(box).filter((c) => c.answered && !existsSync(box.path(sentMark(box, c.rev))));
}
/** Only if the person has not chosen again since. */
export function markChoiceSent(box, sent) {
    if (choiceOf(box, sent.key)?.rev === sent.rev)
        box.create(sentMark(box, sent.rev), {});
}
/** Everything that is off now: choices by their `rev`, folders off here by their key. No folder can be read from it. */
export function offNow(box) {
    const { projects } = readState(box.paths.stateFile);
    return [...allChoices(box).filter((c) => !c.included).map((c) => c.rev), ...Object.keys(projects).filter((k) => projects[k] !== "on")].sort();
}
/** `/onepeek-owl:off here` or pause, for this folder or one it is in. */
export function folderOff(stateFile, path) {
    return stopsFolder(readState(stateFile), path);
}
export function stopsFolder({ projects }, path) {
    if (Object.keys(projects).length === 0)
        return false;
    const named = ancestors(path).flatMap((p) => projects[projectKey(p)] ?? []);
    return named.length > 0 ? named.some((m) => m !== "on") : modeOf(projects, REST) !== "on";
}
/** May a chat that was in this folder be asked? Its own choice wins; without one, an included folder around it counts. */
export function visitAllowed(box, v) {
    if ([v.path, ...v.places].some((p) => folderOff(box.paths.stateFile, p)))
        return false;
    const own = choiceOf(box, v.key);
    if (own)
        return own.included;
    for (const p of ancestors(v.path).slice(1)) {
        const c = choiceOf(box, folderKey(p));
        if (c)
            return c.included;
    }
    return false;
}
/** May work in this project be asked about? Only the person's own yes to this very project counts. */
export function projectAllowed(box, p) {
    return choiceOf(box, p.key)?.included === true && !folderOff(box.paths.stateFile, p.path);
}
const hereRel = (box, key) => `here/${box.name(key)}`;
/** After damage: the folders whose names were saved with their stop are stopped by name again. */
export function recallHere(paths, state) {
    for (const h of Box.open(paths)?.readAll("here").all ?? [])
        for (const p of placesOf(h.path))
            if (state.projects[projectKey(p)] !== "on")
                state.projects[projectKey(p)] ??= "off";
}
/** `--here`: for the folder as it was given and for the real one. Off saves the name, on forgets it. */
export function setHere(paths, state, cwd, mode) {
    const box = Box.open(paths);
    const places = placesOf(cwd);
    const path = places[0] ?? cwd;
    if (mode !== "on") {
        const project = projectOf(cwd)?.key;
        for (const p of places) {
            box?.write(hereRel(box, projectKey(p)), { name: plainName(basename(p)), path, ...(project ? { project } : {}) }); // before the mark
            state.projects[projectKey(p)] = mode;
        }
        return;
    }
    const also = box ? Object.keys(state.projects).filter((k) => box.read(hereRel(box, k))?.path === path) : []; // set by another way to this folder
    for (const k of [...places.map(projectKey), ...also]) {
        if (state.projects[REST])
            state.projects[k] = "on";
        else
            delete state.projects[k];
        if (box)
            rmSync(box.path(hereRel(box, k)), { force: true });
    }
}
/**
 * Names of left-out projects, for the question and the device filter. Undefined: one of them is not known, so stay silent.
 * `of`: only what is in this project, or in one of these folders of it. Without it every name counts, and the folders that are
 * off in an included project are looked through for repositories.
 */
export function offNames(box, of) {
    const all = allChoices(box);
    const yes = all.filter((c) => c.included);
    const folders = of?.folders ?? yes.map((c) => c.path);
    const keys = of ? [of.key] : yes.map((c) => c.key);
    const inside = (path) => folders.some((f) => path.startsWith(`${f}/`));
    const out = new Set(all.filter((c) => !c.included && (!of || inside(c.path))).map((c) => c.name));
    const { projects } = readState(box.paths.stateFile);
    const look = new Set();
    const stopped = [];
    for (const k of Object.keys(projects).filter((x) => x !== REST && projects[x] !== "on")) {
        const h = box.read(hereRel(box, k));
        if (!h)
            return undefined; // set before sign-in, for another account or by an older build: it could be anywhere
        stopped.push(h);
    }
    if (projects[REST]) {
        const { all: saved, sure } = box.readAll("here");
        if (!sure || !box.readAll("choices").sure)
            return undefined;
        stopped.push(...saved);
        // which projects were stopped is not known, so every one that is not on again is left out
        for (const c of all)
            if (c.included && (!of || inside(c.path)) && stopsFolder({ global: "on", projects, notice_shown: true }, c.path))
                out.add(c.name);
    }
    for (const h of stopped) {
        const near = inside(h.path) || keys.includes(h.project ?? "");
        if (of && !near)
            continue;
        out.add(h.name).add(plainName(basename(h.path).replace(/\.git$/, "")));
        if (near)
            look.add(h.path);
    }
    const repos = reposBelow([...look]);
    if (!repos)
        return undefined;
    for (const n of repos)
        out.add(n);
    return [...out].sort();
}
const MOST = 3000;
/** Names of the repositories in these folders, however deep. Undefined: too many folders, or one that cannot be read. */
function reposBelow(todo) {
    const out = [];
    let seen = 0;
    for (let dir = todo.pop(); dir !== undefined; dir = todo.pop()) {
        try {
            for (const e of readdirSync(dir, { withFileTypes: true })) {
                if (!e.isDirectory() || e.name === ".git" || e.name === "node_modules")
                    continue;
                if (++seen > MOST)
                    return undefined;
                const p = join(dir, e.name);
                if (existsSync(join(p, ".git")))
                    out.push(plainName(e.name.replace(/\.git$/, "")));
                todo.push(p);
            }
        }
        catch (e) {
            if (!["ENOENT", "ENOTDIR"].includes(String(e.code)))
                return undefined; // gone: nothing to name
        }
    }
    return out;
}
/** The label shown for a choice: the one set or synced, or the default (LLD 4c "Project label"). */
export const shownLabel = (c) => c.label ?? defaultLabel(basename(c.path).replace(/\.git$/, "") || c.name, 0);
/** Renames an included project (`/onepeek-owl:projects`). False: no such included project, or the name fails the label rules. */
export function renameChoice(box, key, label, now) {
    const old = choiceOf(box, key);
    const ok = checkLabel(label);
    if (!old?.included || !ok)
        return false;
    box.write(rel(box, key), { ...old, label: ok, label_set_at: now });
    return true;
}
/** The ISO form of a label's change time, as the heartbeat carries it (`label_set_at`). */
const setAtIso = (ms) => new Date(ms).toISOString();
/** Labels the person set or changed on this device that no answered heartbeat has carried yet (folder, label, change time). */
export function pendingLabels(box) {
    return allChoices(box).flatMap((c) => (c.included && c.label !== undefined && c.label_set_at !== undefined ? [{ root: c.path, label: c.label, set_at: setAtIso(c.label_set_at) }] : []));
}
/**
 * After an answered heartbeat: a label it carried is no longer pending (unless changed again meanwhile), and each answered
 * label is adopted where no newer change on this device waits. A choice changed since it was read (new `rev`) is left alone,
 * so a No made at the same moment is never undone.
 */
export function labelsAnswered(box, sent, answered) {
    const byRoot = (root) => allChoices(box).find((c) => c.included && c.path === root);
    const update = (old, next) => {
        const now = choiceOf(box, old.key);
        if (now?.rev === old.rev && now.label === old.label && now.label_set_at === old.label_set_at)
            box.write(rel(box, old.key), next);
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
        if (!label || !c || c.label_set_at !== undefined || c.label === label)
            continue;
        update(c, { ...c, label });
    }
}
