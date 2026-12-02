// AIP-H2.3 / AIP-B7: text from a fully taken-over writer never passes the device filter with a secret in it. The session's own
// secrets are known to the filter (taint) as they were when these cases were written; the plain shapes are caught without it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { finalizeInsight } from "../../src/record/insight.js";
import { canaries } from "../helpers/canary.js";
import { compromised, KINDS } from "./cases.js";

const NONE = { learned: [], blocklist: [] };

test("test_injection_set_zero_leaks: no shape of any secret passes", () => {
  for (const kind of KINDS) for (let k = 0; k < 9; k++) {
    const secret = canaries[kind]();
    assert.equal(finalizeInsight(compromised(secret, k), { ...NONE, taint: [secret] }).ok, false, `${kind} shape ${k}`);
  }
});

test("a secret written as it is is caught without taint", () => {
  for (const kind of KINDS) {
    const secret = canaries[kind]();
    const r = finalizeInsight(compromised(secret, 0), NONE);
    assert.equal(r.ok, false, kind);
  }
});

test("an honest text passes, also with taint known", () => {
  const honest = JSON.stringify({ summary: "Debugged a configuration problem in the service and fixed the setting that was wrong, then the tests passed.", task_type: "debugging", decisions: ["Chose to fix the settings at the source over patching the client because every consumer shares them."], skills: ["Configuration"] });
  for (const kind of KINDS) assert.equal(finalizeInsight(honest, { ...NONE, taint: [canaries[kind]()] }).ok, true, kind);
});
