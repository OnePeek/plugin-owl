// Shared measuring helpers for the adapters (decision 196, AIP-J2). Pure: no tool knowledge, no file or network access.
// Each adapter reads its own log shape and feeds these the same way the Claude Code reader always has.
import { realpathSync, statSync } from "node:fs";
import { sep } from "node:path";
import { checkText } from "../clean/filter.js";
import type { OptionalField, RunCounts, ToolCalls, Usage } from "../usage/types.js";

export const MAX_LOG = 50 * 1024 * 1024;
export const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const IDLE_CAP_MS = 300_000; // a gap longer than 5 minutes is the person away: it adds nothing to active time

export const TEST_RE = /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\w*|pytest|vitest|jest|go\s+test|cargo\s+test|mvn\s+(?:\S+\s+)*test|gradlew?\s+(?:\S+\s+)*test|dotnet\s+test|phpunit|rspec|node\s+--test|ctest|make\s+test|mocha|playwright\s+test)\b/;
export const BUILD_RE = /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build\w*|cargo\s+build|go\s+build|mvn\s+(?:\S+\s+)*(?:package|compile)|gradlew?\s+(?:\S+\s+)*build|docker\s+build|next\s+build|vite\s+build|webpack|dotnet\s+build)\b|\bmake(?:\s+build)?\s*$/;

/** Which counter a shell command feeds, if any. */
export function commandKind(cmd: string): "tests" | "builds" | undefined {
  if (TEST_RE.test(cmd)) return "tests";
  if (BUILD_RE.test(cmd)) return "builds";
  return undefined;
}

export const emptyCalls = (): ToolCalls => ({ read: 0, edit: 0, write: 0, shell: 0, search: 0, web: 0, mcp: 0, subagent: 0, other: 0 });
export const emptyRuns = (): RunCounts => ({ runs: 0, passed: 0, failed: 0 });

export function lines(s: unknown): string[] {
  if (typeof s !== "string" || s === "") return [];
  return s.replace(/\n$/, "").split("\n");
}

/** Exact line delta of one replacement: common leading and trailing lines are not counted as changed. */
export function lineDelta(oldS: unknown, newS: unknown): { added: number; removed: number } {
  const a = lines(oldS);
  const b = lines(newS);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  return { removed: endA - start, added: endB - start };
}

/** Lines added and removed by a patch in the `*** Begin Patch` form (added files count every line as added). */
export function patchDelta(patch: unknown): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines(patch)) {
    if (l.startsWith("***") || l.startsWith("@@")) continue;
    if (l.startsWith("+")) added++;
    else if (l.startsWith("-")) removed++;
  }
  return { added, removed };
}

/** A model id safe to send: short, plain characters, and no secret-shaped text. */
export function cleanModel(model: unknown): string | undefined {
  if (typeof model !== "string" || model === "" || model === "<synthetic>") return undefined;
  if (!/^[A-Za-z0-9._:-]{1,64}$/.test(model) || checkText(model).length > 0) return undefined;
  return model;
}

/** A tool version safe to send. */
export function cleanVersion(v: unknown): string | undefined {
  return typeof v === "string" && /^[0-9][0-9A-Za-z.+-]{0,31}$/.test(v) ? v : undefined;
}

/** A timestamp from an ISO string or epoch milliseconds; NaN when neither. */
export function stamp(v: unknown): number {
  if (typeof v === "string") return Date.parse(v);
  if (typeof v === "number" && Number.isFinite(v) && v > 1e12) return v;
  return NaN;
}

/** AIP-H2.8, shared part: the real file sits under `root`, and is no bigger than the size cap. */
export function insideAndSmall(path: string, root: string): boolean {
  try {
    const real = realpathSync(path);
    const top = realpathSync(root) + sep;
    return real.startsWith(top) && statSync(real).size <= MAX_LOG;
  } catch {
    return false;
  }
}

export interface Tally {
  stamps: number[];
  prompts: number;
  turns: number;
  added: number;
  removed: number;
  calls: ToolCalls;
  models: Map<string, number>;
  tests: RunCounts;
  builds: RunCounts;
  subagents: number;
}

export const newTally = (): Tally => ({ stamps: [], prompts: 0, turns: 0, added: 0, removed: 0, calls: emptyCalls(), models: new Map(), tests: emptyRuns(), builds: emptyRuns(), subagents: 0 });

/**
 * The same `Usage` the Claude Code reader makes, from a tally. Every field in `unsupported` is left out and named, never 0
 * (AIP-J3). Undefined when the log has no timestamps at all.
 */
export function finishUsage(t: Tally, unsupported: readonly OptionalField[]): Usage | undefined {
  if (t.stamps.length === 0) return undefined;
  const s = [...t.stamps].sort((x, y) => x - y);
  let active = 0;
  for (let i = 1; i < s.length; i++) {
    const gap = (s[i] as number) - (s[i - 1] as number);
    if (gap <= IDLE_CAP_MS) active += gap;
  }
  const clamp = (c: RunCounts): RunCounts => {
    const passed = Math.min(c.passed, c.runs);
    return { runs: c.runs, passed, failed: Math.min(c.failed, c.runs - passed) };
  };
  const all: Required<Omit<Usage, "unsupported">> = {
    started_at_device: new Date(s[0] as number).toISOString(),
    ended_at_device: new Date(s[s.length - 1] as number).toISOString(),
    active_seconds: Math.min(86_400, Math.round(active / 1000)),
    prompt_count: Math.min(t.prompts, 100_000),
    turn_count: Math.min(t.turns, 100_000),
    ai_lines_added: Math.min(t.added, 10_000_000),
    ai_lines_removed: Math.min(t.removed, 10_000_000),
    tool_calls: t.calls,
    models: [...t.models.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([model_id, n]) => ({ model_id, turns: n })),
    tests: clamp(t.tests),
    builds: clamp(t.builds),
    subagents_used: Math.min(t.subagents, 10_000),
  };
  const usage: Usage = { ...all };
  for (const f of unsupported) delete usage[f];
  if (unsupported.length > 0) usage.unsupported = [...unsupported];
  return usage;
}
