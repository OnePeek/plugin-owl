export const HISTORY_MAX = 20;
/** Failures of the sender's own steps (its store, its binding), not of a send: a later intake that works ends them. */
export const STEP_CODES = new Set(["store_unreadable", "install_mismatch"]);
/** Notes one failure in `c` (the caller saves it). */
export function noteFailure(c, code, at) {
    c.last_error = code;
    c.history = [...(c.history ?? []), { code, at }].slice(-HISTORY_MAX);
}
/** The newest failure that nothing after it has ended, or undefined. */
export function failing(c) {
    const sent = c.last_send_at ?? 0;
    const steps = c.steps_ok_at ?? 0;
    const open = (c.history ?? []).filter((f) => f.at > (STEP_CODES.has(f.code) ? steps : sent));
    return open[open.length - 1];
}
