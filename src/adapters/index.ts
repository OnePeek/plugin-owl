// The adapters this build knows. Only the ones that are on can be connected (AIP-J7).
import { antigravity } from "./antigravity/index.js";
import { claudeCode } from "./claude_code/index.js";
import { codex } from "./codex/index.js";
import { copilotCli } from "./copilot_cli/index.js";
import { cursor } from "./cursor/index.js";
import type { Adapter, ToolId } from "./types.js";

const ADAPTERS: Partial<Record<ToolId, Adapter>> = { claude_code: claudeCode, codex, cursor, copilot_cli: copilotCli, antigravity };

export function adapterFor(tool: ToolId): Adapter | undefined {
  return ADAPTERS[tool];
}

/** The tools that can be connected. */
export function toolsOn(): ToolId[] {
  return shippedTools().filter((t) => ADAPTERS[t]?.on);
}

export function shippedTools(): ToolId[] {
  return Object.keys(ADAPTERS) as ToolId[];
}
