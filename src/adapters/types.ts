// One adapter per AI coding tool (decision 196, LLD AIP-J). The core (sign-in, keys, chain, spool, send, cleaning, record) knows tools only through this interface and the ids below.
import type { HookFile } from "./hookfiles.js";

/** Contract `ToolId`. Expand only: a new tool is a new value and a new adapter folder. */
export const TOOL_IDS = ["claude_code", "codex", "cursor", "copilot_cli", "antigravity"] as const;
export type ToolId = (typeof TOOL_IDS)[number];

/** Display names, as the contract's `ToolId` lists them. */
export const TOOL_NAMES: Record<ToolId, string> = {
  claude_code: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  copilot_cli: "GitHub Copilot CLI",
  antigravity: "Antigravity",
};

/** The tool of an install made before decision 196, and the one a command without `--tool` means. */
export const DEFAULT_TOOL: ToolId = "claude_code";

/** Tools whose records must give every usage field: the server refuses `usage.unsupported` from them (AIP-J3). */
export const GIVES_EVERY_FIELD: readonly ToolId[] = ["claude_code"];

export function isToolId(v: unknown): v is ToolId {
  return typeof v === "string" && (TOOL_IDS as readonly string[]).includes(v);
}

/** What a hook said, in the core's words. */
export interface HookInput {
  /** start: a session began; turn: one turn ended; compact: context is about to be compacted; end: the session ended; prompt: the person sent a message (starts Connect only, never queued, AIP-C4). */
  event: "start" | "turn" | "compact" | "end" | "prompt";
  sessionId: string;
  cwd: string;
}

export interface Adapter {
  /** True when the plug-in starts sign-in by itself (AIP-C3). `installedAt` is when the person installed the plug-in, in ms. */
  autoConnect?: { installedAt(toolHome: string): number | undefined };
  id: ToolId;
  /** False: the tool is off (AIP-J7). Its hooks do nothing and it cannot be connected; a disconnect still cleans up after it. */
  on: boolean;
  /**
   * Read the hook's stdin JSON. Undefined for an event the plug-in ignores or a malformed input. Only the fields of
   * `HookInput` survive: account fields a tool adds (an email, a user id) are dropped here (AIP-J5).
   */
  hookInput(ev: Record<string, unknown>): HookInput | undefined;
  /** The tool's own user-level folder (its config), from the environment the helper runs in. */
  defaultHome(env: Readonly<Record<string, string>>): string;
  /**
   * AIP-J6: the tool's user-level hook file, which the installer edits. Claude Code's comes from the plug-in's own
   * hooks/hooks.json and is skipped while that plug-in is enabled (`ownPlugin`).
   */
  hookFile?: HookFile;
}
