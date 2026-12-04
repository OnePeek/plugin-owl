// One background run of one daily or past job (LLD section 4c), from its project folder to a sorted ending. No file is
// written here: the helper records the ending in the ledger. Every side effect is a port, so each fault can be injected.
import { ownCommits } from "../git/log.js";
import { readAnswer } from "./answer.js";
import { buildInput } from "./input.js";
import { claudeArgs, RUN_TIMEOUT_MS, usesApiKey } from "./launch.js";
export async function runJob(job, projectRoot, p) {
    const { from, to } = job.window;
    const commits = await ownCommits(p.git, projectRoot, from, to);
    if (!Array.isArray(commits))
        return { kind: "wait", reason: "no_git_email" }; // never filled from other authors, never empty
    const reported = job.kind === "daily" ? p.reported(projectRoot, from, to) : [];
    const input = buildInput(p.template, { window: job.window, commits, reported });
    if (input === undefined)
        return { kind: "empty" };
    const bin = p.claude();
    if (!bin)
        return { kind: "stop", problem: "claude_not_found" };
    await p.beforeRun?.();
    const end = await p.runner({ bin, args: claudeArgs(usesApiKey(p.env)), cwd: projectRoot, env: p.env }, input, p.timeoutMs ?? RUN_TIMEOUT_MS);
    return readAnswer(end);
}
