// The v2 usage shapes. Nothing measures them any more; they stay because stored v2 records are still read.

/** Usage fields a tool may be unable to give (contract `Usage.unsupported`). */
export const OPTIONAL_FIELDS = ["turn_count", "ai_lines_added", "ai_lines_removed", "models", "tests", "builds", "subagents_used"] as const;
export type OptionalField = (typeof OPTIONAL_FIELDS)[number];

export interface ToolCalls {
  read: number;
  edit: number;
  write: number;
  shell: number;
  search: number;
  web: number;
  mcp: number;
  subagent: number;
  other: number;
}
export interface RunCounts {
  runs: number;
  passed: number;
  failed: number;
}
export interface Usage {
  started_at_device: string;
  ended_at_device: string;
  active_seconds: number;
  prompt_count: number;
  tool_calls: ToolCalls;
  // The fields below may be left out, and only when the tool cannot give them: each one left out is named in `unsupported`
  // and is never sent as 0 (AIP-J3, contract `Usage`). Claude Code gives every field.
  turn_count?: number;
  ai_lines_added?: number;
  ai_lines_removed?: number;
  models?: { model_id: string; turns: number }[];
  tests?: RunCounts;
  builds?: RunCounts;
  subagents_used?: number;
  unsupported?: OptionalField[];
}

export interface Commit {
  hash: string;
  files_changed: number;
  insertions: number;
  deletions: number;
}
