// The same limit for a No in the question box over an earlier Yes: the order to delete what waits is on the disk by then.
import assert from "node:assert/strict";
import { chmodSync, existsSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { onAsk } from "../../src/hook/ask.js";
import { pathsFor } from "../../src/paths.js";
import { setChoice } from "../../src/project/choices.js";
import { projectOf } from "../../src/project/key.js";
import { projectQuestion } from "../../src/project/question.js";
import { Box } from "../../src/state/store.js";
import { addedByHook, LIMIT_MS, shown } from "../helpers/latency.js";

test(`a No in the question box adds under ${LIMIT_MS} ms at p95`, () => {
  let runs = 0;
  const a = addedByHook("PostToolUse", {
    signedIn: true,
    before: (home) => {
      const paths = pathsFor(join(home, ".onepeek", "worklog"));
      const cwd = join(realpathSync(home), "shop");
      const p = projectOf(cwd)!;
      const q = projectQuestion(p);
      const sid = `lat-no-${runs++}`;
      for (const d of ["choices", "asked"]) rmSync(join(paths.root, "ask", d), { recursive: true, force: true });
      rmSync(join(paths.root, "orders"), { recursive: true, force: true });
      const call = { session_id: sid, tool_name: "AskUserQuestion", tool_use_id: "call-1", tool_input: { questions: [q] } };
      onAsk({ hook_event_name: "SessionStart", session_id: sid, cwd }, paths, true);
      onAsk({ hook_event_name: "PreToolUse", ...call }, paths, true);
      setChoice(Box.open(paths)!, p, true, Date.now());
      return { ...call, tool_response: { questions: [q], answers: { [q.question]: "No" } } };
    },
    after: (home) => assert.equal(readdirSync(join(home, ".onepeek", "worklog", "orders")).length, 1, "the hook did its work in every run"),
  });
  assert.ok(runs > 100);
  console.log(shown("box No", a));
  assert.ok(a.ms < LIMIT_MS, shown("box No", a));
});

for (const stuck of [false, true]) {
  test(`a No that cannot be saved (${stuck ? "Owl is paused everywhere" : "the Yes is removed"}) adds under ${LIMIT_MS} ms at p95`, { skip: process.getuid?.() === 0 && "root writes everywhere" }, () => {
    let runs = 0;
    const at = (home: string) => {
      const paths = pathsFor(join(home, ".onepeek", "worklog"));
      return { paths, dir: join(paths.root, "ask", "choices") };
    };
    const open = (dir: string): void => {
      chmodSync(dir, 0o700);
      for (const n of readdirSync(dir)) chmodSync(join(dir, n), 0o600);
    };
    const a = addedByHook("PostToolUse", {
      signedIn: true,
      before: (home) => {
        const { paths, dir } = at(home);
        const p = projectOf(join(realpathSync(home), "shop"))!;
        const q = projectQuestion(p);
        const sid = `lat-lost-${runs++}`;
        for (const d of [dir, join(paths.root, "ask", "asked"), join(paths.root, "orders")]) rmSync(d, { recursive: true, force: true });
        writeFileSync(join(paths.root, "running"), "");
        const call = { session_id: sid, tool_name: "AskUserQuestion", tool_use_id: "call-1", tool_input: { questions: [q] } };
        onAsk({ hook_event_name: "SessionStart", session_id: sid, cwd: p.path }, paths, true);
        onAsk({ hook_event_name: "PreToolUse", ...call }, paths, true);
        setChoice(Box.open(paths)!, p, true, Date.now());
        for (const n of readdirSync(dir)) chmodSync(join(dir, n), stuck ? 0o400 : 0o600);
        chmodSync(dir, 0o500);
        return { ...call, tool_response: { questions: [q], answers: { [q.question]: "No" } } };
      },
      after: (home) => {
        const { paths, dir } = at(home);
        open(dir);
        assert.equal(existsSync(join(paths.root, "running")), !stuck, "the hook did its work in every run");
        assert.equal(Box.open(paths)!.list("choices").length, 1);
      },
    });
    const name = `box No that cannot be saved${stuck ? ", paused" : ""}`;
    console.log(shown(name, a));
    assert.ok(a.ms < LIMIT_MS, shown(name, a));
  });
}
