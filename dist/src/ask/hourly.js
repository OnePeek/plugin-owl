// The hourly rule (LLD 4c "Hourly ask"), as pure functions so the hook decides from local facts in well under 100 ms:
// a project is asked when at least 60 minutes and at least 3 finished turns lie between its last hourly claim (or, before
// any, the chat's first noted event) and now. The job covers one clock hour on the server's clock (F20).
export const HOURLY_MIN_MS = 60 * 60_000;
export const HOURLY_MIN_TURNS = 3;
/** The point the rule counts from: the last claim, else the chat's start. A clock set back counts from now. */
function since(f) {
    const at = f.lastClaimAt ?? f.chatStartAt;
    return at === undefined ? undefined : Math.min(at, f.now);
}
export function hourlyDue(f) {
    const from = since(f);
    if (from === undefined)
        return false;
    if (f.lastClaimAt !== undefined && f.now < f.lastClaimAt)
        return Math.abs(f.now - f.lastClaimAt) >= HOURLY_MIN_MS; // set back: never silent longer than an hour
    if (f.now - from < HOURLY_MIN_MS)
        return false;
    return f.turns.filter((t) => t > from && t <= f.now).length >= HOURLY_MIN_TURNS;
}
/** The clock hour the claim falls in, on the server's clock. Two claims are at least 60 minutes apart, so never in one hour. */
export function clockHour(deviceNow, serverOffsetMs = 0) {
    const at = deviceNow + serverOffsetMs;
    const from = at - (((at % HOURLY_MIN_MS) + HOURLY_MIN_MS) % HOURLY_MIN_MS);
    return { from: new Date(from).toISOString(), to: new Date(from + HOURLY_MIN_MS).toISOString() };
}
export const internalRun = () => process.env["ONEPEEK_WORKLOG_INTERNAL"] === "1";
export function quickSkip(ev, canAsk, internal = internalRun()) {
    if (internal)
        return "internal";
    if (!canAsk)
        return "headless";
    if (ev["permission_mode"] === "plan")
        return "plan";
    return ev["stop_hook_active"] === false ? undefined : "active"; // unclear counts as active: never a loop (F10)
}
