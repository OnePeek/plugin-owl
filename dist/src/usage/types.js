// The shapes every adapter produces and the core consumes (LLD section 5, AIP-J2). Local only; the record is built from
// these field by field (record/build.ts).
/** Usage fields a tool may be unable to give (contract `Usage.unsupported`). */
export const OPTIONAL_FIELDS = ["turn_count", "ai_lines_added", "ai_lines_removed", "models", "tests", "builds", "subagents_used"];
