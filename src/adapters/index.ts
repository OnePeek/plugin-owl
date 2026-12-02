// The adapters this build ships. A tool without one here cannot be installed or captured.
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

export function shippedTools(): ToolId[] {
  return Object.keys(ADAPTERS) as ToolId[];
}
