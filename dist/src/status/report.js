import { Box, boundTo, readState } from "../state/store.js";
import { isOff } from "../state/off.js";
import { reviewWaits } from "../ask/items.js";
import { REASONS } from "../reasons.js";
import { failing } from "./history.js";
/** A local failure code as a contract `ReasonCode`: the server's own refusal, else `unavailable`. */
function reasonCode(code) {
    return REASONS.includes(code) ? code : "unavailable";
}
/**
 * LLD 4d: OnePeek refused a gap entry's format (422 `schema_invalid`) and Owl waits an hour to try again; never
 * `needs_reset`. The state sentence "format refused, waiting" is shown while this holds.
 */
export function formatRefusedWaiting(c, now) {
    return !c.blocked && c.last_error === "schema_invalid" && (c.next_attempt_at ?? 0) > now && failing(c)?.code === "schema_invalid";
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
