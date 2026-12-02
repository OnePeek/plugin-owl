// The shapes every adapter produces and the core consumes (LLD section 5, AIP-J2). Local only; the record is built from
// these field by field (record/build.ts).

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

/** One block of the session as the summariser and the usage code see it. Local only; never serialised into a record. */
export type ToolStep = { kind: "tool"; ts: number; name: string; target: string; command?: string; ok?: boolean; note?: string; out?: string; added?: number; removed?: number };
export type Step = { kind: "prompt"; ts: number; text: string } | { kind: "reply"; ts: number; text: string } | ToolStep;

export interface Parsed {
  /** The tool's own version, read from its session log. */
  version?: string;
  usage: Usage | undefined;
  steps: Step[];
}
