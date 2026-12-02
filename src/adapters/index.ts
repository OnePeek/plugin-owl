// The adapters this build ships. A tool without one here cannot be installed or captured.
import { claudeCode } from "./claude_code/index.js";
import type { Adapter, ToolId } from "./types.js";

const ADAPTERS: Partial<Record<ToolId, Adapter>> = { claude_code: claudeCode };

export function adapterFor(tool: ToolId): Adapter | undefined {
  return ADAPTERS[tool];
}

export function shippedTools(): ToolId[] {
  return Object.keys(ADAPTERS) as ToolId[];
}
