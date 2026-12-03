// The device status report (decisions 202, 624; contract `DeviceStatusReport`): state only, never a project, path, name or
// text. Computed from local files on every hook (cheap, no network); the helper posts it when it changed and otherwise at
// most every 15 minutes while hooks fire. The device's own order: not_sending (sends_failing > plugin_outdated >
// insights_off) > waiting_review > paused > off_some_projects > active.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Box, boundTo, readJson, readState, writeJsonPrivate } from "../state/store.js";
import { envOff, isOff } from "../state/off.js";
import { reviewWaits } from "../ask/items.js";
import { REASONS } from "../reasons.js";
import { failing } from "./history.js";
export const REPORT_EVERY_MS = 15 * 60_000;
/** A report that could not be made is tried again after this, at the earliest. */
export const REPORT_RETRY_MS = 60_000;
const statusFile = (root) => join(root, "status.json");
/** A local failure code as a contract `ReasonCode`: the server's own refusal, else `unavailable`. */
export function reasonCode(code) {
    return REASONS.includes(code) ? code : "unavailable";
}
/** This device's state now, from its own files only. */
export function computeStatus(paths, c, now) {
    const f = failing(c);
    if (f)
        return { state: "not_sending", reason: "sends_failing", last_error: reasonCode(f.code) };
    if (c.build_status === "retired")
        return { state: "not_sending", reason: "plugin_outdated" };
    const b = boundTo(paths);
    if (b && !b.consent)
        return { state: "not_sending", reason: "insights_off" };
    const box = Box.open(paths);
    if (box && reviewWaits(box, now))
        return { state: "waiting_review" };
    const st = readState(paths.stateFile);
    if (isOff(paths) || st.global !== "on" || c.server_state === "paused")
        return { state: "paused" };
    if (Object.values(st.projects).some((m) => m !== "on"))
        return { state: "off_some_projects" };
    return { state: "active" };
}
const same = (a, b) => a !== undefined && a.state === b.state && a.reason === b.reason && a.last_error === b.last_error;
export const lastReport = (root) => readJson(statusFile(root), {});
/** Nothing can be reported: never signed in, signed out, revoked, or tracking is off by the environment. */
function cannotReport(paths, c) {
    return envOff() || !existsSync(paths.vaultFile) || existsSync(paths.removingFile) || existsSync(paths.disconnectedFile) || c.blocked === "revoked" || c.blocked === "expired" || c.blocked === "reconnect";
}
/** A report should go now: the state changed, or the last one is 15 minutes old. */
export function reportDue(paths, c, now, report = computeStatus(paths, c, now)) {
    if (cannotReport(paths, c))
        return false;
    const last = lastReport(paths.root);
    if ((last.wait_until ?? 0) > now)
        return false;
    return !same(last.sent, report) || now - (last.at ?? 0) >= REPORT_EVERY_MS;
}
export function noteReported(root, report, now) {
    writeJsonPrivate(statusFile(root), { sent: report, at: now });
}
export function noteReportFailed(root, now, waitMs) {
    writeJsonPrivate(statusFile(root), { ...lastReport(root), wait_until: now + Math.max(waitMs, REPORT_RETRY_MS) });
}
