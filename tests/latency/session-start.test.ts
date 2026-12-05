// Owl v4 SessionStart budget (plan T238 "Performance"): p95 of the whole hook run under 150 ms (its timeout is 5 s), and its
// own work within the hook limit over an empty Node start. Signed in, in an included project, with the session line due on
// every run (the status counts are made from the current mark), so the hook does all its v4 session-start work.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { statusFile } from "../../src/helper/heartbeat.js";
import { sessionMark } from "../../src/helper/since.js";
import { pathsFor } from "../../src/paths.js";
import { addedByHook, LIMIT_MS, shown } from "../helpers/latency.js";

const BUDGET_MS = 150;

test(`SessionStart with the session line: whole run under ${BUDGET_MS} ms at p95, own work under ${LIMIT_MS} ms`, () => {
  let lines = 0;
  const a = addedByHook("SessionStart", {
    signedIn: true,
    before: (home) => {
      const paths = pathsFor(join(home, ".onepeek", "worklog"));
      mkdirSync(paths.helperDir, { recursive: true });
      writeFileSync(statusFile(paths.helperDir), JSON.stringify({ state: "working", session_mark: sessionMark(paths.root) ?? null, insights_since_session: 3, past_done_since_session: 1, projects: [] }));
      return {};
    },
    after: (home) => {
      if (sessionMark(pathsFor(join(home, ".onepeek", "worklog")).root) !== undefined) lines += 1;
    },
  });
  console.log(shown("SessionStart (session line)", a));
  assert.ok(lines > 0, "the session line path ran");
  assert.ok(a.total < BUDGET_MS, shown("SessionStart", a));
  assert.ok(a.ms < LIMIT_MS, shown("SessionStart", a));
});
