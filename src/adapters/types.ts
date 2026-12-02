// One adapter per AI coding tool (decision 196, LLD AIP-J). The core (sign-in, keys, chain, spool, send, cleaning, record,
// summary) knows tools only through this interface and the ids below.
import type { Parsed } from "../usage/types.js";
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

/** What a hook said, in the core's words. The queue stores exactly these fields. */
export interface HookInput {
  /** start: a session began; turn: one turn ended; compact: context is about to be compacted; end: the session ended; prompt: the person sent a message (starts Connect only, never queued, AIP-C4). */
  event: "start" | "turn" | "compact" | "end" | "prompt";
  sessionId: string;
  /** Empty when the hook gives no path: the adapter's `locateLog` finds it later. */
  transcriptPath: string;
  cwd: string;
  /** The model the hook names, already cleaned by the adapter (`cleanModel`); only for a tool whose log names none. */
  model?: string;
}

/** One queued hook event, as the core hands it back to the adapter at parse time (the queue's time, not the log's). */
export interface HookEvent {
  event: string;
  /** Epoch milliseconds when the hook fired, on this device. */
  ts: number;
  model?: string;
}

/** A log in a format the adapter's tests did not pin becomes a `held` gap with this reason, never a guess (AIP-J4). */
export type ParseResult = { ok: true; parsed: Parsed } | { ok: false; reason: "unsupported_format" };

export interface Adapter {
  /** True when the plug-in starts sign-in by itself (AIP-C3). `installedAt` is when the person installed the plug-in, in ms. */
  autoConnect?: { installedAt(toolHome: string): number | undefined };
  id: ToolId;
  /**
   * Read the hook's stdin JSON. Undefined for an event the plug-in ignores or a malformed input. Only the four fields of
   * `HookInput` survive: account fields a tool adds (an email, a user id) are dropped here (AIP-J5).
   */
  hookInput(ev: Record<string, unknown>): HookInput | undefined;
  /** The tool's own user-level folder (its config and session logs), from the environment the helper runs in. */
  defaultHome(env: Readonly<Record<string, string>>): string;
  /**
   * AIP-H2.8: true only for a log inside the tool's own folder, named for this session, under the size cap. It narrows the
   * path; it does not make a crafted log impossible (LLD section 11 accepted risk).
   */
  logAllowed(path: string, toolHome: string, sessionId: string): boolean;
  /** The session's log when the hook gave no path, or undefined. */
  locateLog(toolHome: string, sessionId: string): string | undefined;
  /**
   * Exact usage and steps from the log text; pure. `hooks` are the session's queued hook events, oldest first: an adapter
   * whose log carries no times or models (Cursor) measures from them; the others ignore them.
   */
  parse(raw: string, hooks?: readonly HookEvent[]): ParseResult;
  /**
   * True when the tool fires a hook as its session ends. The core then waits much longer before it treats a quiet session
   * as crashed (a session left open past the short idle wait is still running, and would otherwise be counted twice);
   * false: no closing hook, so the short idle wait is the only way a finished session is found.
   */
  sessionEndHook: boolean;
  /** AIP-J7: true only for a tool with a headless mode that runs with no tools, no file reads and no network. */
  writesSummary: boolean;
  /**
   * True only when the adapter's tests run on recorded real logs of a pinned tool version (spec 9.2). False: built from the
   * tool's documented examples only, so the installer says the tool is untested and its sessions may come in as held gaps.
   */
  testedOnRealLogs: boolean;
  /**
   * AIP-J6: the tool's user-level hook file, which the installer edits. Undefined for a tool whose hooks come with its own
   * plug-in package (Claude Code: the plug-in manifest, spec 9.1).
   */
  hookFile?: HookFile;
}
