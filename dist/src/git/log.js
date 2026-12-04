// Owl's git reads (LLD section 4c, founder 12-04 option a). The ONLY history read that feeds a background run is one fixed,
// read-only command: own commits (by user.email), date, title and files-changed count, last 200, never a diff, a body or
// another ref. The other read is the local `remote get-url origin` for the project ref (decision 679); it never leaves the
// laptop. Every command is an argument list, never a shell line. A folder that is gone or not git gives an empty list.
// A project with no git user.email gives "no email" (LLD 4d), never an empty list: its job waits, it never ends empty.
import { execFile } from "node:child_process";
import { pickEnv } from "../state/env.js";
const MAX_COMMITS = 200;
const GIT_ENV = ["PATH", "HOME", "USERPROFILE", "SYSTEMROOT", "LANG", "LC_ALL"];
export const realGit = (args) => new Promise((resolve) => {
    const env = { ...pickEnv(GIT_ENV), GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
    execFile("git", [...args], { env, timeout: 10_000, maxBuffer: 1 << 20, windowsHide: true }, (err, out) => resolve(err ? undefined : String(out)));
});
/**
 * The one history command, exactly as the LLD writes it. git matches --author as a pattern over "Name <email>", so the
 * address goes in with its angle brackets under --fixed-strings: the whole address, literally, whatever the repo's
 * grep.patternType says (john@co.com never matches bigjohn@co.com, and '.' is a dot, not any character).
 */
export function logArgs(project, email, since, until) {
    return ["-C", project, "log", "--fixed-strings", `--author=<${email}>`, "--no-merges", "-n", String(MAX_COMMITS), `--since=${since}`, `--until=${until}`, "--format=%aI%x1f%s", "--shortstat"];
}
export const emailArgs = (project) => ["-C", project, "config", "--get", "user.email"];
export const originArgs = (project) => ["-C", project, "remote", "get-url", "origin"];
/** Read only when no email is set: is this folder a git work tree at all (a gone folder fails it too)? */
export const repoArgs = (project) => ["-C", project, "rev-parse", "--is-inside-work-tree"];
const SHORTSTAT = /^\s*(\d+) files? changed/;
/** Parses `--format=%aI%x1f%s --shortstat` output. A commit without a stat line changed 0 files. */
export function parseLog(out) {
    const list = [];
    for (const line of out.split("\n")) {
        const sep = line.indexOf("\x1f");
        if (sep > 0) {
            list.push({ date: line.slice(0, sep), title: line.slice(sep + 1), files: 0 });
            continue;
        }
        const m = SHORTSTAT.exec(line);
        const last = list[list.length - 1];
        if (m && last)
            last.files = Number(m[1]);
    }
    return list.slice(0, MAX_COMMITS);
}
/**
 * The person's own commits in [since, until). No email set (or not one address): `no_email`, never another author's work
 * and never an empty list. Only a real git work tree waits: a folder that is not git (or is gone) ends empty as before,
 * checked with one `rev-parse --is-inside-work-tree` read, made only when no email is set.
 */
export async function ownCommits(git, project, since, until) {
    const email = (await git(emailArgs(project)))?.trim();
    if (!email || /[\r\n]/.test(email))
        return (await git(repoArgs(project)))?.trim() === "true" ? { kind: "no_email" } : [];
    const out = await git(logArgs(project, email, since, until));
    return out === undefined ? [] : parseLog(out);
}
/** The origin URL, or undefined (no origin, not git, folder gone). Local only. */
export async function originUrl(git, project) {
    const u = (await git(originArgs(project)))?.trim();
    return u ? u : undefined;
}
