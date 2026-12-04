// The test run never reaches the real OS key store: scripts/test-env.mjs puts tests/helpers/fake-bin first on PATH, and the
// product's own key store command (realExec, env cut to KEYSTORE_ENV) finds the fake `security` and `secret-tool`.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { realExec } from "../../src/keystore/os.js";
import { fakeBin, SYS_PATH } from "../helpers/paths.js";

test("key store: under the test run, `security` and `secret-tool` are the fakes, never the real commands", async () => {
  const home = process.env["HOME"] ?? "";
  const log = join(home, ".fake-keystore", "calls.log");
  const before = existsSync(log) ? readFileSync(log, "utf8").length : 0;
  const mac = await realExec("security", ["find-generic-password", "-s", "owl-fake-probe", "-a", "probe", "-w"]);
  assert.equal(mac.code, 44, "missing item, as the real one answers");
  const linux = await realExec("secret-tool", ["lookup", "service", "owl-fake-probe"]);
  assert.equal(linux.ok, false);
  const after = readFileSync(log, "utf8");
  assert.ok(after.length > before);
  assert.match(after.slice(before), /security find-generic-password\nsecret-tool lookup\n/);
});

test("key store: a spawned Owl process with the tests' bare PATH also finds the fake `security` first", () => {
  const found = execFileSync("/bin/sh", ["-c", "command -v security"], { env: { PATH: SYS_PATH } }).toString().trim();
  assert.equal(found, join(fakeBin(), "security"));
});
