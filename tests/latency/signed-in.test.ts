// The same limit after sign-in, in an included project, where the hook also finds the project and notes times (LLD §14, AIP-C4).
import assert from "node:assert/strict";
import { test } from "node:test";
import { addedByHook, LIMIT_MS, shown } from "../helpers/latency.js";

for (const event of ["UserPromptSubmit", "Stop"]) {
  test(`signed in: ${event} adds under ${LIMIT_MS} ms at p95 over an empty Node start`, () => {
    const a = addedByHook(event, { signedIn: true });
    console.log(shown(`signed-in ${event}`, a));
    assert.ok(a.ms < LIMIT_MS, shown(event, a));
  });
}
