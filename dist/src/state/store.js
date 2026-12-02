import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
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
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
}
export function readState(file) {
    const s = readJson(file, {});
    const ok = (m) => m === "on" || m === "paused" || m === "off";
    const projects = {};
    for (const [k, v] of Object.entries(s.projects ?? {}))
        if (ok(v))
            projects[k] = v;
    return { global: ok(s.global) ? s.global : "on", projects, notice_shown: s.notice_shown === true };
}
export function writeState(file, state) {
    writeJsonPrivate(file, state);
}
/** Capture is allowed only when neither the global nor the project mode stops it. */
export function captureAllowed(state, projectKey) {
    if (state.global !== "on")
        return false;
    const p = state.projects[projectKey];
    return p === undefined || p === "on";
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
