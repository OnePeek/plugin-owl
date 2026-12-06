// Schema 4 paths and reason codes (contract ai-plugin.yaml). Invented data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PATHS, reasonOf } from "../../../src/send/contract.js";

const ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

test("v4 paths: heartbeat and disconnect sit under the install", () => {
  assert.equal(PATHS.heartbeat(ID), `/api/v1/connectors/ai-plugin/installs/${ID}/heartbeat`);
  assert.equal(PATHS.disconnect(ID), `/api/v1/connectors/ai-plugin/installs/${ID}/disconnect`);
});

test("v4 reasons: job_already_recorded and invalid_label are read from a problem body", () => {
  assert.equal(reasonOf({ reason_code: "job_already_recorded" }), "job_already_recorded");
  assert.equal(reasonOf({ reason_code: "INVALID_LABEL" }), "invalid_label");
});
