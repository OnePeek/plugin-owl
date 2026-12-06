import { readAnswer } from "./answer.js";
import { buildInput, macAddresses } from "./input.js";
import { chatFolder, RUN_TIMEOUT_MS, runArgs } from "./launch.js";
export async function runJob(job, projectRoot, p) {
    const { from, to } = job.window;
    const bin = p.claude();
    if (!bin)
        return { kind: "stop", problem: "claude_not_found" };
    const reported = job.kind === "daily" ? p.reported(projectRoot, from, to) : [];
    const addresses = [...(p.mac ?? macAddresses)(), ...(p.addresses?.(projectRoot) ?? [])];
    const template = job.kind === "past" ? p.templates.past : p.templates.daily;
    const input = buildInput(template, { window: job.window, chats: chatFolder(projectRoot, p.env), addresses, reported });
    await p.beforeRun?.();
    const end = await p.runner({ bin, args: runArgs(projectRoot, p.env), cwd: projectRoot, env: p.env }, input, p.timeoutMs ?? RUN_TIMEOUT_MS);
    return readAnswer(end);
}
