import { createHash, createHmac, randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { BREAKER_STALE_MS, breakIfStale } from "../cli/lock.js";
import { open, seal } from "../keystore/crypto.js";
import { removeDir } from "./remove.js";
import { connectedLine } from "../words/state.js";
export const DEFAULT_STATE = { global: "on", projects: {}, notice_shown: false };
export function readJson(file, fallback) {
    try {
        return JSON.parse(readFileSync(file, "utf8"));
    }
    catch {
        return fallback;
    }
}
/** Atomic, user-only write: temp file then rename. */
export function writeJsonPrivate(file, value) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
}
/**
 * In `projects`: every folder that is not named itself. The file was damaged, so nobody knows which folders were stopped; each
 * stays stopped until the person turns it on there.
 */
export const REST = "*";
/** Nothing can be said about the modes: everything is paused, and so is every folder. */
const unknownState = () => ({ global: "paused", projects: { [REST]: "paused" }, notice_shown: false });
function parseState(raw) {
    const plain = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
    const ok = (m) => m === "on" || m === "paused" || m === "off";
    try {
        const s = JSON.parse(raw);
        if (!plain(s) || !ok(s.global) || !plain(s.projects) || !Object.values(s.projects).every(ok))
            return undefined;
        return { global: s.global, projects: s.projects, notice_shown: s.notice_shown === true };
    }
    catch {
        return undefined;
    }
}
/** The modes as they were saved. `bad`: they are not known, so all counts as paused. No file at all: on, as on a first connect. */
export function loadState(file) {
    let raw;
    try {
        raw = readFileSync(file, "utf8");
    }
    catch (e) {
        return e.code === "ENOENT" ? { state: { ...DEFAULT_STATE, projects: {} } } : { state: unknownState(), bad: "unreadable" };
    }
    const state = parseState(raw);
    return state ? { state } : { state: unknownState(), bad: "damaged" };
}
/** The modes as they were saved, also when Owl is paused by its missing file. */
export const savedState = (file) => loadState(file).state;
/** Is the saved mode surely on? */
export const savedOn = ({ stateFile }) => savedState(stateFile).global === "on";
/** The mode of one folder key by itself. */
export const modeOf = (projects, key) => projects[key] ?? projects[REST] ?? "on";
/** The modes that count. */
export function readState(file) {
    const s = savedState(file);
    return { ...s, global: s.global === "on" && !existsSync(runFile(dirname(file))) ? "paused" : s.global };
}
/**
 * Empty; made by connect and by resume. Without it everything is paused, for every process. So a stop needs no room on the
 * disk: the file only has to go.
 */
const RUN = "running";
const runFile = (root) => join(root, RUN);
/** Paused only because the file is missing: a stop that could not be saved, or an install from before this file. */
export const lacksRunFile = (paths) => savedState(paths.stateFile).global === "on" && !existsSync(runFile(paths.root));
export function beginStart(paths) {
    mkdirSync(paths.root, { recursive: true, mode: 0o700 });
    const mine = `${runFile(paths.root)}.${process.pid}.${randomBytes(4).toString("hex")}`;
    writeFileSync(mine, "", { flag: "wx", mode: 0o600 });
    return {
        finish: () => {
            renameSync(mine, runFile(paths.root));
            if (!existsSync(paths.vaultFile) || existsSync(paths.removingFile) || existsSync(paths.disconnectedFile))
                stopAll(paths); // a disconnect overlapped
        },
        cancel: () => rmSync(mine, { force: true }),
    };
}
/** Pauses everything: nothing is written, so it works on a full disk. The first step of every stop. False: it did not work. */
export function stopAll({ root }) {
    try {
        for (const n of readdirSync(root))
            if (n.startsWith(`${RUN}.`))
                rmSync(join(root, n), { force: true });
    }
    catch {
        // the file itself is what counts
    }
    try {
        rmSync(runFile(root), { force: true });
        syncDir(root);
    }
    catch {
        // looked at below
    }
    return !existsSync(runFile(root));
}
/** Pause or off, also of one folder: no question that is open may still be answered. */
function dropIfStopped(file, state) {
    if (state.global !== "on" || Object.values(state.projects).some((m) => m !== "on"))
        dropOpen(dirname(file));
}
const MODES_WAIT_MS = BREAKER_STALE_MS + 2_000; // a crash of another command only delays this one
const modesLock = (file) => `${file}.lock`;
/**
 * Changes the controls so that two commands at once lose nothing: read, changed and written under a lock of their own, which
 * is held for moments and never for a send. A lock whose owner is dead, or that is very old, is broken (cli/lock.ts). Throws
 * when it cannot be saved now; then nothing was changed.
 */
export function changeState(file, fn) {
    const lock = modesLock(file);
    const mine = `${process.pid}-${randomBytes(6).toString("hex")}`;
    const isMine = () => {
        try {
            return readFileSync(lock, "utf8") === mine;
        }
        catch {
            return false;
        }
    };
    const end = Date.now() + MODES_WAIT_MS;
    while (!createOnce(lock, mine)) {
        if (breakIfStale(lock))
            continue;
        if (Date.now() >= end)
            throw new Error("another command changes the modes");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 + Math.random() * 10);
    }
    let s;
    try {
        const { state, bad } = loadState(file);
        if (bad === "unreadable")
            throw new Error("the modes cannot be read now"); // nothing is written over them
        s = state;
        fn(s);
        if (!isMine())
            throw new Error("the lock was broken"); // this process was stopped for very long
        writeDurable(file, `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`, JSON.stringify(s));
    }
    finally {
        if (isMine())
            rmSync(lock, { force: true });
    }
    dropIfStopped(file, s);
}
/** A disconnect, or its end: no lock of a command that died stays. */
export function dropModes(file) {
    stopAll({ root: dirname(file) });
    for (const f of [file, modesLock(file), `${modesLock(file)}.break`])
        rmSync(f, { force: true });
}
/** Capture is allowed only when neither the global nor the project mode stops it. */
export function captureAllowed(state, projectKey) {
    if (state.global !== "on")
        return false;
    return modeOf(state.projects, projectKey) === "on";
}
/** Device-local project key (never sent): a short hash of the working directory. FNV-1a, so the hook needs no crypto import. */
export function projectKey(cwd) {
    let h = 0x811c9dc5;
    for (let i = 0; i < cwd.length; i++) {
        h ^= cwd.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
}
export const askDir = (root) => join(root, "ask");
const bindingFile = (root) => join(askDir(root), "binding.json");
const keyFile = (root) => join(askDir(root), "key");
const epochFile = (root) => join(askDir(root), "epoch");
export const tokenDir = (root) => join(askDir(root), "tokens");
/** Creates `file` whole, or not at all when it exists: of many processes exactly one gets true. */
function createOnce(file, body) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
        writeFileSync(tmp, body, { mode: 0o600 });
        linkSync(tmp, file);
        return true;
    }
    catch (e) {
        if (e.code === "EEXIST")
            return false;
        throw e;
    }
    finally {
        rmSync(tmp, { force: true });
    }
}
/** The batch of waiting items the person is asked about (ask/items.ts). */
export const itemsDir = (root) => join(askDir(root), "items");
/** Deletes every open token and the open batch of items, and voids one that is being made right now (its epoch is over). */
export function dropOpen(root) {
    if (!existsSync(askDir(root)))
        return; // nothing is made before sign-in
    writeJsonPrivate(epochFile(root), randomBytes(8).toString("hex"));
    removeDir(tokenDir(root));
    removeDir(itemsDir(root));
}
export const epoch = (root) => readJson(epochFile(root), "");
const ordersDir = (root) => join(root, "orders");
/** On the disk when this returns. Throws when it could not be saved. */
export function saveOrder(paths, order) {
    const dir = ordersDir(paths.root);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, `${randomBytes(16).toString("hex")}.json`);
    writeDurable(file, `${file}.tmp`, JSON.stringify(order));
    syncDir(paths.root);
}
/** Whole and on the disk before it gets its name, so a power cut leaves the old file or the new one. */
function writeDurable(file, tmp, body) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    try {
        const fd = openSync(tmp, "wx", 0o600);
        try {
            writeFileSync(fd, body);
            fsyncSync(fd);
        }
        finally {
            closeSync(fd);
        }
        renameSync(tmp, file);
    }
    catch (e) {
        rmSync(tmp, { force: true });
        throw e;
    }
    syncDir(dirname(file));
}
/** The new name is on the disk too. Not every system can do this to a folder; the file itself is written either way. */
function syncDir(dir) {
    try {
        const fd = openSync(dir, "r");
        try {
            fsyncSync(fd);
        }
        finally {
            closeSync(fd);
        }
    }
    catch {
        // Windows
    }
}
/** The files of the orders that are not carried out yet. Throws when that cannot be told. */
export function orderFiles(paths) {
    try {
        return readdirSync(ordersDir(paths.root)).filter((n) => !n.endsWith(".tmp")).map((n) => join(ordersDir(paths.root), n));
    }
    catch (e) {
        if (e.code === "ENOENT")
            return [];
        throw e;
    }
}
/** Undefined: damaged, so it is not known whose work was meant. Throws when it cannot be read now. */
export function readOrder(file) {
    const raw = readFileSync(file, "utf8");
    try {
        const o = JSON.parse(raw);
        if (typeof o.installId !== "string" || typeof o.accountId !== "string" || typeof o.reason !== "string")
            return undefined;
        // one bad project: nobody knows which was meant
        if (o.projects !== undefined && !(Array.isArray(o.projects) && o.projects.length > 0 && o.projects.every((p) => typeof p === "string" && p !== "")))
            return undefined;
        return o;
    }
    catch {
        return undefined;
    }
}
/** Must something be deleted before anything is sent? Not known counts as yes. */
export function ordersWait(paths) {
    try {
        return orderFiles(paths).length > 0;
    }
    catch {
        return true;
    }
}
/** A disconnect has deleted all work. */
export const dropOrders = (paths) => removeDir(ordersDir(paths.root));
/** An order saved while a disconnect ran: that one deleted all work, and nothing about the person stays. */
export function endIfDisconnected(paths) {
    if (existsSync(paths.disconnectedFile) && !existsSync(paths.removingFile)) {
        dropOrders(paths);
        stopAll(paths);
    }
}
/** The install and account as Connect last wrote them, whatever the consent is (for the helper). */
export function boundTo(paths) {
    const b = readJson(bindingFile(paths.root), {});
    return b.installId && b.accountId ? { installId: b.installId, accountId: b.accountId, consent: b.consent === true, consentVersion: b.consentVersion ?? "" } : undefined;
}
/** The hook's own gate on an account: signed in, not disconnecting, insights consent is yes. */
export function binding(paths) {
    if (!existsSync(paths.vaultFile) || existsSync(paths.removingFile) || existsSync(paths.disconnectedFile))
        return undefined;
    const b = readJson(bindingFile(paths.root), {});
    return b.installId && b.accountId && b.consentVersion && b.consent === true ? b : undefined;
}
/**
 * Called by the helper, under the file lock, after Connect and whenever the stored answer changes. Another account: every
 * token, choice, claim and chat note goes. The same account with a new install keeps its choices and claims, never a token.
 */
export function writeBinding(paths, b) {
    const old = readJson(bindingFile(paths.root), {});
    if (old.accountId !== b.accountId) {
        rmSync(bindingFile(paths.root), { force: true }); // first: a run cut off here has no account, not the wrong one
        removeDir(askDir(paths.root));
    }
    if (!existsSync(keyFile(paths.root)))
        createOnce(keyFile(paths.root), randomBytes(32));
    writeJsonPrivate(bindingFile(paths.root), b);
    if (old.installId !== b.installId || !b.consent || old.consentVersion !== b.consentVersion)
        dropOpen(paths.root);
}
/** Disconnect: nothing about projects or asking stays. */
export function wipeAsk(paths) {
    rmSync(bindingFile(paths.root), { force: true });
    removeDir(askDir(paths.root));
}
/** Sealed small files. Names on disk are keyed hashes, so neither a folder nor a chat id can be read from them. */
export class Box {
    paths;
    key;
    who;
    constructor(paths, key, who) {
        this.paths = paths;
        this.key = key;
        this.who = who;
    }
    /** Undefined unless someone is signed in and consent is yes. Makes no file. */
    static open(paths) {
        const who = binding(paths);
        if (!who)
            return undefined;
        try {
            const key = readFileSync(keyFile(paths.root));
            return key.length === 32 ? new Box(paths, key, who) : undefined;
        }
        catch {
            return undefined;
        }
    }
    name(s) {
        return createHmac("sha256", this.key).update(s).digest("hex").slice(0, 32);
    }
    path(rel) {
        return join(askDir(this.paths.root), rel);
    }
    /** The content, only if it was written for this account (and this build could open it). */
    read(rel) {
        return this.readAs(rel, rel);
    }
    /** `as`: the place it was written to, for a file that was moved. */
    readAs(rel, as) {
        try {
            const v = JSON.parse(open(this.key, readFileSync(this.path(rel), "utf8"), as).toString("utf8"));
            return v.account === this.who.accountId ? v.body : undefined;
        }
        catch {
            return undefined;
        }
    }
    sealed(rel, body) {
        return seal(this.key, Buffer.from(JSON.stringify({ account: this.who.accountId, body })), rel);
    }
    write(rel, body) {
        const file = this.path(rel);
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
        writeFileSync(tmp, this.sealed(rel, body), { mode: 0o600 });
        renameSync(tmp, file);
    }
    /** True for exactly one of many processes. */
    create(rel, body) {
        return createOnce(this.path(rel), this.sealed(rel, body));
    }
    /** Everything in this folder that can be read; `sure`: nothing is missing. None there at all is sure. Each file is read once. */
    readAll(rel) {
        try {
            const read = readdirSync(this.path(rel)).filter((n) => !n.endsWith(".tmp")).map((n) => this.read(`${rel}/${n}`));
            const all = read.flatMap((x) => x ?? []);
            return { all, sure: all.length === read.length };
        }
        catch (e) {
            return { all: [], sure: e.code === "ENOENT" };
        }
    }
    list(rel) {
        try {
            return readdirSync(this.path(rel)).filter((n) => !n.endsWith(".tmp"));
        }
        catch {
            return [];
        }
    }
}
export const sha256 = (s) => createHash("sha256").update(s).digest("hex");
/** The one line after Connect (decision 621; LLD 4d): the account email and the insights answer, kept only until shown. */
const connectedFile = (root) => join(root, "connected.json");
export function noteConnected(root, email, insights = true) {
    writeJsonPrivate(connectedFile(root), { ...(email ? { email } : {}), insights });
}
/** A disconnect leaves no email behind. */
export function dropConnected(root) {
    rmSync(connectedFile(root), { force: true });
}
/** Takes a note once: of many hooks exactly one gets it (an atomic rename). */
function takeOnce(file, keep) {
    const mine = `${file}.${randomBytes(6).toString("hex")}.taken`;
    try {
        renameSync(file, mine);
    }
    catch {
        return undefined;
    }
    const v = readJson(mine, undefined);
    try {
        if (keep)
            renameSync(mine, keep);
    }
    catch {
        // only the later read is lost
    }
    rmSync(mine, { force: true });
    return v;
}
/** The line, once. */
export function takeConnected(root) {
    const v = takeOnce(connectedFile(root));
    if (v === undefined)
        return undefined;
    return connectedLine(typeof v.email === "string" && v.email !== "" ? v.email : undefined, v.insights !== false);
}
/**
 * A connect that ended without connecting (LLD 4d, J3/J4): `connect/ended-note.json` `{why}`, one of the fixed reasons.
 * The hook shows it once at the next message (it is renamed to `ended-last.json`, which `owl_status` still reads); a
 * connect that connects removes both.
 */
const endedDir = (root) => join(root, "connect");
const endedNote = (root) => join(endedDir(root), "ended-note.json");
const endedLast = (root) => join(endedDir(root), "ended-last.json");
export function noteEnded(root, why) {
    mkdirSync(endedDir(root), { recursive: true, mode: 0o700 });
    writeJsonPrivate(endedNote(root), { why });
}
export function dropEnded(root) {
    rmSync(endedDir(root), { recursive: true, force: true });
}
/** The reason, once (for the hook's line). */
export function takeEnded(root) {
    const v = takeOnce(endedNote(root), endedLast(root));
    return typeof v?.why === "string" ? v.why : undefined;
}
/** The last reason, shown or not (for `owl_status`); reads only. */
export function lastEnded(root) {
    for (const f of [endedNote(root), endedLast(root)]) {
        const v = readJson(f, {});
        if (typeof v.why === "string")
            return v.why;
    }
    return undefined;
}
/** The helper's no-email notes (LLD 4d, record 928): `notes/no-git-email/<choice key>` `{since, label}`. */
export const noEmailDir = (root) => join(root, "notes", "no-git-email");
export function noEmailNotes(root) {
    let names;
    try {
        names = readdirSync(noEmailDir(root)).filter((n) => !n.includes("."));
    }
    catch {
        return [];
    }
    return names.flatMap((key) => {
        const v = readJson(join(noEmailDir(root), key), {});
        return typeof v.label === "string" && typeof v.since === "string" ? [{ key, since: v.since, label: v.label }] : [];
    });
}
/**
 * The helper's project-ref note (S3, T107 partial-2 decision 2): `notes/project-refs/<choice key>` `{project_ref}`, the keyed ref
 * the job ledger names this project by. No label, no path. Absent or unreadable: undefined (callers fall back).
 */
export const projectRefsDir = (root) => join(root, "notes", "project-refs");
export function projectRefOf(root, key) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(key))
        return undefined;
    const ref = readJson(join(projectRefsDir(root), key), {}).project_ref;
    return typeof ref === "string" && ref.length > 0 ? ref : undefined;
}
/**
 * The no-email line for this project, at most once a UTC day (LLD 4d): of many hooks exactly one gets it (an exclusive
 * create of `notes/no-git-email-shown/<key>.<day>`; older days of the key go). False: no note, or shown today already.
 */
export function takeNoEmailToday(root, key, now) {
    if (!/^[0-9a-f]{64}$/.test(key) || !existsSync(join(noEmailDir(root), key)))
        return false;
    const dir = join(root, "notes", "no-git-email-shown");
    const day = new Date(now).toISOString().slice(0, 10);
    try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(join(dir, `${key}.${day}`), "", { flag: "wx", mode: 0o600 });
    }
    catch {
        return false; // shown today, or the folder cannot be written: never a line twice
    }
    try {
        for (const n of readdirSync(dir))
            if (n.startsWith(`${key}.`) && n !== `${key}.${day}`)
                rmSync(join(dir, n), { force: true });
    }
    catch {
        // an old marker only takes room
    }
    return true;
}
