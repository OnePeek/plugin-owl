// The latency test can still fail: a hook made slow on purpose goes over its limit.
import assert from "node:assert/strict";
import { test } from "node:test";
import { addedByHook, LIMIT_MS, shown } from "../helpers/latency.js";

const SLOW = ["--import", `data:text/javascript,Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,100)`];

test("a hook that is slow on one run in five is over the limit", () => {
  const a = addedByHook("UserPromptSubmit", { preload: (i) => (i % 5 === 0 ? SLOW : []) });
  console.log(shown("slow UserPromptSubmit", a));
  assert.ok(a.ms >= a.limit, shown("slow UserPromptSubmit", a));
  assert.ok(a.speed >= 1 && a.limit >= LIMIT_MS, "a fast machine never tightens the budget");
});
