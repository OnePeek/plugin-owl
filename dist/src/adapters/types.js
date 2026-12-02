/** Contract `ToolId`. Expand only: a new tool is a new value and a new adapter folder. */
export const TOOL_IDS = ["claude_code", "codex", "cursor", "copilot_cli", "antigravity"];
/** Display names, as the contract's `ToolId` lists them. */
export const TOOL_NAMES = {
    claude_code: "Claude Code",
    codex: "Codex",
    cursor: "Cursor",
    copilot_cli: "GitHub Copilot CLI",
    antigravity: "Antigravity",
};
/** The tool of an install made before decision 196, and the one a command without `--tool` means. */
export const DEFAULT_TOOL = "claude_code";
/** Tools whose records must give every usage field: the server refuses `usage.unsupported` from them (AIP-J3). */
export const GIVES_EVERY_FIELD = ["claude_code"];
export function isToolId(v) {
    return typeof v === "string" && TOOL_IDS.includes(v);
}
