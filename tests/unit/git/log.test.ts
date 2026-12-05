// Owl's git reads (LLD 4e): the only argv here is `remote get-url origin`, for the project ref; no history command exists.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import * as log from "../../../src/git/log.js";

test("git: originUrl runs exactly `-C <project> remote get-url origin` and trims; none gives undefined", async () => {
  const calls: (readonly string[])[] = [];
  const git: log.GitExec = async (a) => (calls.push(a), "git@github.com:me/app.git\n");
  assert.equal(await log.originUrl(git, "/p"), "git@github.com:me/app.git");
  assert.deepEqual(calls, [["-C", "/p", "remote", "get-url", "origin"]]);
  assert.equal(await log.originUrl(async () => undefined, "/p"), undefined);
  assert.equal(await log.originUrl(async () => "  \n", "/p"), undefined);
});

test("git: the module exports no history read (log, user.email, rev-parse --is-inside-work-tree)", () => {
  assert.deepEqual(Object.keys(log).sort(), ["originArgs", "originUrl", "realGit"]);
  const src = readFileSync(new URL("../../../../src/git/log.ts", import.meta.url), "utf8");
  for (const bad of ['"log"', '"config"', '"rev-parse"', "--author="]) assert.ok(!src.includes(bad), bad);
});
