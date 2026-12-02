// The installer (decision 196, AIP-J6, LLD section 7 `src/install/`): finds the AI coding tools on this device, writes
// OnePeek Owl's hook entries into each tool's own user-level hook file, prints every file it wrote, and on uninstall
// removes exactly the entries it wrote (kept in a small list of its own). It never touches a person's own hooks, never a
// project-level or managed hook file, and never a file it cannot read as JSON. It names no tool: the adapters do.
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { adapterFor, shippedTools } from "../adapters/index.js";
import { TOOL_NAMES } from "../adapters/types.js";
import { readJson, writeJsonPrivate } from "../state/store.js";
function readList(file) {
    const v = readJson(file, {});
    return Array.isArray(v.written) ? v.written : [];
}
/** The document in a hook file; undefined when the file exists but is not a JSON object (then it is left alone). */
function readDoc(file) {
    if (!existsSync(file))
        return {};
    try {
        const v = JSON.parse(readFileSync(file, "utf8"));
        return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
    }
    catch {
        return undefined;
    }
}
/** Atomic write in the file's own folder; a symlinked hook file is written where it points. */
function writeDoc(file, doc) {
    const target = existsSync(file) ? realpathSync(file) : file;
    mkdirSync(dirname(target), { recursive: true });
    const tmp = `${target}.onepeek-owl.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, target);
}
export function install(o) {
    let list = readList(o.listFile);
    const done = [];
    for (const tool of shippedTools()) {
        if (o.only !== undefined && tool !== o.only)
            continue;
        const a = adapterFor(tool);
        const hf = a?.hookFile;
        if (!a || !hf) {
            if (o.only === tool)
                o.out(`${TOOL_NAMES[tool]}: its hooks come with its own plug-in; nothing to write here.`);
            continue;
        }
        const home = a.defaultHome(o.env);
        if (!hf.installed(home)) {
            o.out(`${TOOL_NAMES[tool]}: not found on this computer, skipped.`);
            continue;
        }
        if (hf.ownPlugin?.(home)) {
            o.out(`${TOOL_NAMES[tool]}: the OnePeek Owl plug-in is enabled, so its hooks come from there; nothing was written.`);
            o.viaPlugin?.(tool);
            continue;
        }
        const file = hf.path(home);
        const existed = existsSync(file);
        const doc = readDoc(file);
        if (doc === undefined) {
            o.out(`${TOOL_NAMES[tool]}: ${file} is not a JSON object, so it was left unchanged. Fix it and run setup again.`);
            continue;
        }
        const before = list.filter((w) => w.tool === tool && w.file === file);
        const cmd = o.command(tool);
        let next = doc;
        for (const w of before)
            next = hf.remove(next, w.cmd); // an earlier install of ours (another path) is replaced, not doubled
        next = hf.add(next, cmd);
        writeDoc(file, next);
        // a file that did not exist before our first write counts as ours to delete once empty, also across re-runs
        const created = before.length > 0 ? before.some((x) => x.created) : !existed;
        const w = { tool, file, created, cmd };
        list = [...list.filter((x) => !(x.tool === tool && x.file === file)), w];
        writeJsonPrivate(o.listFile, { written: list });
        done.push(w);
        o.out(`${TOOL_NAMES[tool]}: wrote ${file}`);
        if (hf.trustHint)
            o.out(`  ${hf.trustHint}`);
        if (!a.testedOnRealLogs)
            o.out(`  Not yet tested on real ${TOOL_NAMES[tool]} sessions: a session OnePeek Owl cannot read is sent as a held gap, with no numbers.`);
    }
    if (done.length === 0)
        o.out("No hook file was written.");
    return done;
}
export function uninstall(o) {
    const list = readList(o.listFile);
    const removed = [];
    const kept = [];
    for (const w of list) {
        const hf = adapterFor(w.tool)?.hookFile;
        if ((o.only !== undefined && w.tool !== o.only) || !hf) {
            kept.push(w);
            continue;
        }
        const doc = readDoc(w.file);
        if (doc === undefined) {
            o.out(`${TOOL_NAMES[w.tool]}: ${w.file} is not a JSON object, so it was left unchanged; remove the OnePeek Owl entries by hand.`);
            kept.push(w);
            continue;
        }
        if (existsSync(w.file)) {
            const next = hf.remove(doc, w.cmd);
            if (w.created && hf.empty(next))
                rmSync(realpathSync(w.file));
            else
                writeDoc(w.file, next);
        }
        removed.push(w);
        o.out(`${TOOL_NAMES[w.tool]}: removed OnePeek Owl from ${w.file}`);
    }
    if (kept.length === 0)
        rmSync(o.listFile, { force: true });
    else
        writeJsonPrivate(o.listFile, { written: kept });
    if (removed.length === 0)
        o.out("Nothing to remove: no hook file was written by this installer.");
    return removed;
}
