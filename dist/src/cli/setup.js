// `owl setup` (decision 198, UC-PLG-001 step 1): wires every AI coding tool found on this computer (the installer, AIP-J6),
// then connects each wired tool in turn in the same run, one "Connect this device?" page per tool (decision 196). The
// terminal gets one result line; everything else (files written, per-tool notes) goes to the setup log and `status`.
import { appendFileSync, chmodSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { install, uninstall } from "../install/index.js";
import { deployBuild, pruneCopies } from "../install/home.js";
import { hookCommand } from "../install/main.js";
import { readJson } from "../state/store.js";
import { DEFAULT_TOOL, TOOL_NAMES } from "../adapters/types.js";
import { connect, resultLine, shownEmail } from "./commands.js";
export async function setup(out, o) {
    const log = setupLog(o.logFile, o.now ?? Date.now);
    log("setup started");
    const wired = [];
    // hooks point at a stable copy, never at npm's cache (which npm may clear)
    let home;
    try {
        home = deployBuild(o.runRoot, o.owlBase, o.version);
    }
    catch {
        out.line(`OnePeek Owl could not be copied to ${o.owlBase}. Nothing was changed.`);
        return [];
    }
    log(`build copied to ${home}`);
    const script = join(home, "dist", "src", "hook", "enqueue.js");
    if (hookCommand(o.node, script, DEFAULT_TOOL) === undefined) {
        out.line("The install path holds a quote or line break, which a hook command cannot carry. Nothing was changed.");
        return [];
    }
    const written = install({
        env: o.env,
        listFile: o.listFile,
        command: (tool) => hookCommand(o.node, script, tool),
        out: log,
        viaPlugin: (tool) => void wired.push(tool),
        ...(o.only ? { only: o.only } : {}),
    });
    for (const w of written)
        if (!wired.includes(w.tool))
            wired.push(w.tool);
    // a copy no hook points at any more (an older version) is removed
    pruneCopies(o.owlBase, readJson(o.listFile, {}).written?.map((w) => w.cmd?.sh ?? "") ?? []);
    const results = [];
    for (let i = 0; i < wired.length; i++) {
        const tool = wired[i];
        const next = wired[i + 1];
        const ctx = await o.open(tool);
        const v = ctx.vault();
        if (v.install && !o.reset) {
            // already connected on an earlier run: logging is on, no page is opened again
            log(`${TOOL_NAMES[tool]}: already connected (install ${v.install.install_id}).`);
            const email = shownEmail(v.account_email);
            results.push({ ok: true, tool, ...(email ? { email } : {}) });
            continue;
        }
        const r = await connect(ctx, out, { ...(o.connectOpts?.(tool) ?? {}), log, ...(o.reset ? { reset: true } : {}), ...(next ? { next } : {}) });
        log(`${TOOL_NAMES[tool]}: ${r.ok ? "connected" : `not connected (${r.why ?? "unknown"})`}.`);
        results.push(r);
    }
    const line = resultLine(results);
    log(line);
    out.line(line);
    return results;
}
/**
 * Removes the hook entries setup wrote (for one tool, or all) and every copy under `owlBase` that no remaining hook points
 * at: after the last tool is uninstalled, `~/.onepeek/owl` is empty.
 */
export function unwire(o) {
    uninstall({ env: o.env, listFile: o.listFile, out: o.out, ...(o.only ? { only: o.only } : {}) });
    pruneCopies(o.owlBase, readJson(o.listFile, {}).written?.map((w) => w.cmd?.sh ?? "") ?? []);
}
/** Appends timestamped lines to the setup log (user-only file). A log that cannot be written never stops setup. */
export function setupLog(file, now) {
    return (line) => {
        try {
            mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
            appendFileSync(file, `${new Date(now()).toISOString()} ${line}\n`, { mode: 0o600 });
            chmodSync(file, 0o600);
        }
        catch {
            // the terminal line still tells the outcome
        }
    };
}
