// The one-use token in each question. Stored only as a hash, with the project, chat, source and period it was made for. The
// save tool hands it back; with no valid token nothing is saved (AIP-H2.8). It has no expiry: a late answer is taken
// (decision 621); the next question of the project replaces it.
import { createHash, randomBytes } from "node:crypto";
import { renameSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { defaultPaths } from "../paths.js";
import { allChoices, choiceOf, offNames, projectAllowed } from "../project/choices.js";
import { flagOff, isOff } from "../state/off.js";
import { Box, dropOpen, epoch, readJson, readState } from "../state/store.js";
import { reported } from "./claim.js";
import { chatAllowed } from "./session.js";
const TOKEN = /^[A-Za-z0-9_-]{32}$/;
const hash = (token) => createHash("sha256").update(token).digest("hex");
/** Off, paused here or on the web, or blocked by the server: nothing is asked or saved. */
export function quiet(paths) {
    const c = readJson(paths.controlsFile, {});
    return isOff(paths) || readState(paths.stateFile).global !== "on" || c.server_state === "paused" || c.blocked !== undefined;
}
/** Opens the one token of a project (an older one goes). Throws when nothing may be asked now. */
export function openToken(input) {
    const paths = input.paths ?? defaultPaths();
    const at = epoch(paths.root); // before the checks: a pause or a No after them voids this token
    const box = Box.open(paths);
    const c = box && allChoices(box).find((x) => x.ref === input.projectId);
    if (!box || !c || quiet(paths) || !projectAllowed(box, c) || !chatAllowed(box, input.sessionId))
        throw new Error("nothing may be asked now");
    const token = randomBytes(24).toString("base64url");
    const dir = `tokens/${box.name(c.key)}`;
    for (const n of box.list(dir))
        rmSync(box.path(`${dir}/${n}`), { force: true });
    const { sessionId, sessionRef, source, periodStart, periodEnd, facts, window } = input;
    const s = { projectId: c.ref, sessionId, sessionRef, source, periodStart, periodEnd, ...(facts ? { facts } : {}), ...(window ? { window } : {}), installId: box.who.installId, accountId: box.who.accountId, consentVersion: box.who.consentVersion, key: c.key, rev: c.rev, epoch: at, off: input.off ?? [] };
    box.write(`${dir}/${hash(token)}`, s);
    return token;
}
/** Everything the token was made under still holds: account, install, consent, choice, no pause. */
function check(box, s) {
    const { paths } = box;
    if (!s)
        return null;
    if (s.installId !== box.who.installId || s.accountId !== box.who.accountId || s.consentVersion !== box.who.consentVersion)
        return null;
    const c = choiceOf(box, s.key);
    if (!c || c.rev !== s.rev || c.ref !== s.projectId || s.epoch !== epoch(paths.root))
        return null;
    if (quiet(paths) || !projectAllowed(box, c) || !chatAllowed(box, s.sessionId))
        return null;
    const off = offNames(box);
    if (!off)
        return null; // a left-out name is not known, so the filter would miss it
    const { key: _k, rev: _r, epoch: _e, off: asked, ...ticket } = s;
    return { box, key: c.key, ticket: { ...ticket, offNames: [...new Set([...asked, ...off])].sort() } };
}
function find(token, paths, take) {
    if (typeof token !== "string" || !TOKEN.test(token))
        return null;
    const box = Box.open(paths);
    if (!box)
        return null;
    if (flagOff(paths))
        dropOpen(paths.root);
    const h = hash(token);
    for (const dir of box.list("tokens")) {
        const rel = `tokens/${dir}/${h}`;
        if (!take) {
            const s = box.read(rel);
            if (s)
                return check(box, s);
            continue;
        }
        const mine = `${rel}.${randomBytes(6).toString("hex")}.taken.tmp`;
        try {
            renameSync(box.path(rel), box.path(mine)); // atomic: one caller gets it
        }
        catch {
            continue;
        }
        const s = box.readAs(mine, rel);
        rmSync(box.path(mine), { force: true });
        return check(box, s);
    }
    return null;
}
/** The ticket of a token that is good now. It stays unused. */
export function peekToken(token, now, paths = defaultPaths()) {
    return find(token, paths, false)?.ticket ?? null;
}
/** The ticket, once, and only if everything it was made under still holds. */
export function takeToken(token, now, paths = defaultPaths()) {
    const good = find(token, paths, true);
    if (!good)
        return null;
    reported(good.box, good.key, now);
    return good.ticket;
}
/** How many tokens are open (tests and `status`). */
export function openTokens(paths) {
    try {
        const root = join(paths.root, "ask", "tokens");
        return readdirSync(root).flatMap((d) => readdirSync(join(root, d))).length;
    }
    catch {
        return 0;
    }
}
