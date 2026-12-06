// What /onepeek-owl:status says about Owl's reports (R2, LLD 4c): the jobs that are due, the ones that gave up and why, and the
// ones the server refused ("not sent: <reason>"). It reads only the plain, content-free ledger files under `jobs/` (one per
// job, written by the helper); a file it cannot read is skipped. Nothing here opens a key or the network.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
const OPEN = new Set(["due", "running", "written", "queued"]);
const KINDS = new Set(["hourly", "daily", "past"]);
const STATES = new Set([...OPEN, "acked", "gave_up", "dropped"]);
const CODE = /^[a-z0-9_]{1,64}$/;
function viewOf(v) {
    if (!v || typeof v !== "object")
        return undefined;
    const j = v;
    const w = j["window"];
    if (!KINDS.has(j["kind"]) || !STATES.has(j["state"]) || typeof j["project_ref"] !== "string")
        return undefined;
    if (typeof w?.["from"] !== "string" || typeof w["to"] !== "string")
        return undefined;
    const code = (k) => (typeof j[k] === "string" && CODE.test(j[k]) ? j[k] : undefined); // a code, never text
    return {
        kind: j["kind"],
        project_ref: j["project_ref"],
        window: { from: w["from"].slice(0, 10), to: w["to"].slice(0, 10) },
        state: j["state"],
        ...(typeof j["next_try"] === "string" ? { next_try: j["next_try"] } : {}),
        ...(code("last_error") ? { last_error: code("last_error") } : {}),
        ...(code("reason") ? { reason: code("reason") } : {}),
        ...(j["state"] === "due" && j["wait"] === "no_git_email" ? { wait: "no_git_email" } : {}),
    };
}
/** Every readable job of the ledger in `<root>/jobs`. */
export function readJobs(root) {
    const dir = join(root, "jobs");
    let names;
    try {
        names = readdirSync(dir);
    }
    catch {
        return [];
    }
    return names.flatMap((n) => {
        if (!/^[0-9a-f]{64}\.json$/.test(n))
            return [];
        try {
            return viewOf(JSON.parse(readFileSync(join(dir, n), "utf8"))) ?? [];
        }
        catch {
            return [];
        }
    });
}
/** Plain words for a gave-up reason (GaveUpReason). */
const GAVE_UP_WORDS = {
    attempts_exhausted: "tried 3 times without an answer",
    update_needed: "Claude Code needs an update",
    server_refused: "OnePeek refused it",
};
/** Plain words for a job's wait (LLD 4d; the same words as owl_status). */
export const WAIT_WORDS = {
    no_git_email: "git has no user.email in this project",
};
/** The project refs whose daily or past job waits for a git user.email (owl_status, /onepeek-owl:status). */
export const noEmailRefs = (jobs) => new Set(jobs.filter((j) => j.wait === "no_git_email").map((j) => j.project_ref));
const what = (j, label) => {
    const span = j.kind === "hourly" ? j.window.from : j.window.from === j.window.to ? j.window.from : `${j.window.from} to ${j.window.to}`;
    return `${j.kind} report for ${label(j.project_ref)} (${span})`;
};
/** The status lines about reports, newest windows first; at most `max` lines of each kind. */
export function reportLines(jobs, label, max = 10) {
    const sorted = [...jobs].sort((a, b) => b.window.from.localeCompare(a.window.from));
    const due = sorted.filter((j) => OPEN.has(j.state));
    const notSent = sorted.filter((j) => j.state === "gave_up" && j.reason === "server_refused");
    const gaveUp = sorted.filter((j) => j.state === "gave_up" && j.reason !== "server_refused");
    const out = [];
    if (due.length > 0) {
        out.push(`Reports due: ${due.length}.`);
        for (const j of due.slice(0, max))
            out.push(`  ${what(j, label)}: ${j.wait ? `waiting: ${WAIT_WORDS[j.wait]}` : j.state === "queued" ? "waiting to send" : "not written yet"}${!j.wait && j.last_error ? ` (last try: ${j.last_error})` : ""}.`);
    }
    if (gaveUp.length > 0) {
        out.push(`Reports Owl gave up on: ${gaveUp.length}.`);
        for (const j of gaveUp.slice(0, max))
            out.push(`  ${what(j, label)}: gave up: ${GAVE_UP_WORDS[j.reason ?? ""] ?? j.reason ?? "unknown reason"}.`);
    }
    if (notSent.length > 0) {
        out.push(`Reports not sent: ${notSent.length}.`);
        for (const j of notSent.slice(0, max))
            out.push(`  ${what(j, label)}: not sent: ${j.last_error ?? "refused"}.`);
    }
    return out;
}
