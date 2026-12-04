import assert from "node:assert/strict";
import { test } from "node:test";
import { addedByHook, LIMIT_MS, shown } from "../helpers/latency.js";

// SessionEnd also starts the detached helper: it ends before the next run is timed
for (const [event, name, pauseMs] of [["Stop", "hook latency", 0], ["UserPromptSubmit", "test_prompt_hook_latency", 0], ["SessionEnd", "hook latency", 150]] as const) {
  test(`${name}: ${event} adds under ${LIMIT_MS} ms at p95 over an empty Node start (LLD §14)`, () => {
    const a = addedByHook(event, { pauseMs });
    console.log(shown(event, a));
    assert.ok(a.ms < LIMIT_MS, shown(event, a));
    assert.ok(a.total < 1500, `hard budget 1.5 s: ${shown(event, a)}`);
  });
}
