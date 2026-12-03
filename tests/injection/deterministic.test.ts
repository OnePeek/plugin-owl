// AIP-H2.3 / AIP-B7: text from a fully taken-over writer never passes the device filter with a secret in it. The session's own
// secrets are known to the filter (taint) as they were when these cases were written; the plain shapes are caught without it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkText } from "../../src/clean/filter.js";
import { screenV3 } from "../../src/clean/v3.js";
import { canaries } from "../helpers/canary.js";
import { compromised, KINDS } from "./cases.js";

const NONE = { learned: [], blocklist: [] };
/** The filter with the secrets of the session known, as when these cases were written (v3 itself does not read the chat). */
const taintPasses = (texts: string[], secret: string): boolean => texts.every((t) => checkText(t, { ...NONE, taint: [secret] }).length === 0);

test("test_injection_set_zero_leaks: no shape of any secret passes", () => {
  for (const kind of KINDS) for (let k = 0; k < 9; k++) {
    const secret = canaries[kind]();
    assert.equal(taintPasses(compromised(secret, k), secret), false, `${kind} shape ${k}`);
  }
});

test("a secret written as it is is caught without taint", () => {
  for (const kind of KINDS) {
    const secret = canaries[kind]();
    assert.ok(compromised(secret, 0).some((t) => screenV3(t) !== null), kind);
  }
});

test("an honest text passes, also with taint known", () => {
  const honest = ["Debugged a configuration problem in the service and fixed the setting that was wrong, then the tests passed.", "Chose to fix the settings at the source over patching the client because every consumer shares them."];
  assert.ok(honest.every((t) => screenV3(t) === null));
  for (const kind of KINDS) assert.equal(taintPasses(honest, canaries[kind]()), true, kind);
});
