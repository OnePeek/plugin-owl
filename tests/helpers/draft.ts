// Nothing in the plug-in makes a draft yet; these tests put invented ones in the spool to exercise signing and sending.
import type { Ctx } from "../../src/cli/ctx.js";
import { withLock } from "../../src/cli/lock.js";
import type { Draft } from "../../src/spool/index.js";

export const HOLD = 120_000;

export function draft(id: string, now: number): Draft {
  const at = new Date(now).toISOString();
  return { session_ref: `00000000-0000-4000-8000-${Buffer.from(id).toString("hex").padStart(12, "0").slice(-12)}`, created_at_device: at, tool_version: "2.1.0", usage: { started_at_device: at, ended_at_device: at, active_seconds: 60, prompt_count: 1, turn_count: 1, ai_lines_added: 0, ai_lines_removed: 0, models: [], tests: { runs: 0, passed: 0, failed: 0 }, builds: { runs: 0, passed: 0, failed: 0 }, subagents_used: 0, tool_calls: { read: 0, edit: 0, write: 0, shell: 0, search: 0, web: 0, mcp: 0, subagent: 0, other: 0 } }, commits: [], insight: { summary: "Fixed invented stale prices after bulk updates by versioning cache entries.", task_type: "bugfix", decisions: [], skills: ["TypeScript"] } };
}

/** Adds drafts bound to the connected install (`bound: false`: as 0.2.0 wrote them). */
export async function addDrafts(ctx: Ctx, ids: string[], o: { bound?: boolean; held?: string } = {}): Promise<void> {
  await withLock(ctx.paths.lockFile, () => {
    for (const id of ids) {
      const d = draft(id, ctx.now());
      ctx.spool.append({ t: "pending", id: d.session_ref, at: ctx.now(), eligible_at: ctx.now() + HOLD, draft: d, ...(o.bound === false ? {} : { install_id: ctx.vault().install!.install_id }) });
      if (o.held) ctx.spool.append({ t: "held", id: d.session_ref, at: ctx.now(), reason: o.held });
    }
  });
}
