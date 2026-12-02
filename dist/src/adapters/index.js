// The adapters this build ships. A tool without one here cannot be installed or captured.
import { antigravity } from "./antigravity/index.js";
import { claudeCode } from "./claude_code/index.js";
import { codex } from "./codex/index.js";
import { copilotCli } from "./copilot_cli/index.js";
import { cursor } from "./cursor/index.js";
const ADAPTERS = { claude_code: claudeCode, codex, cursor, copilot_cli: copilotCli, antigravity };
export function adapterFor(tool) {
    return ADAPTERS[tool];
}
export function shippedTools() {
    return Object.keys(ADAPTERS);
}
