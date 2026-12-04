export const LEDGER_FORMAT = 1;
export const JOB_STATES = ["due", "running", "written", "queued", "acked", "gave_up", "dropped"];
export const ENDED = new Set(["acked", "gave_up", "dropped"]);
/** Counted as `due_jobs` in the heartbeat. */
export const OPEN = new Set(["due", "running", "written", "queued"]);
const NEXT = {
    due: ["running", "written", "acked", "dropped"], // written: no input, outcome empty without a run
    running: ["due", "written", "acked", "dropped"],
    written: ["queued", "due", "acked", "dropped"],
    queued: ["acked", "gave_up", "dropped"],
    acked: [],
    gave_up: [],
    dropped: [],
};
export const JOB_WAITS = ["no_git_email"];
export const canMove = (from, to) => NEXT[from].includes(to);
export function isJob(v) {
    if (!v || typeof v !== "object")
        return false;
    const j = v;
    return (j.format === LEDGER_FORMAT &&
        typeof j.id === "string" && /^[0-9a-f]{64}$/.test(j.id) &&
        (j.kind === "hourly" || j.kind === "daily" || j.kind === "past") &&
        typeof j.project_ref === "string" &&
        typeof j.window?.from === "string" && typeof j.window?.to === "string" &&
        JOB_STATES.includes(j.state) &&
        Number.isInteger(j.attempts) &&
        typeof j.next_try === "string" && typeof j.owl_version === "string" && typeof j.made_at === "string" &&
        (j.wait === undefined || JOB_WAITS.includes(j.wait)));
}
