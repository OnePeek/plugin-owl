// The bins run when started through a symlink, as `npx @onepeek/owl` and any npm bin start them (T107: through npx the
// command printed nothing and exited 0). The run uses a throwaway HOME and CLAUDE_CONFIG_DIR and stops before any state.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { isMain } from "../../src/entry.js";
import { REASONS, reasonOf } from "../../src/send/contract.js";

const CLI = fileURLToPath(new URL("../../src/cli/cli.js", import.meta.url));

test("test_bin_acts_when_started_through_a_symlink", () => {
  const home = mkdtempSync(join(tmpdir(), "owl-entry-"));
  try {
    const bin = join(home, "node_modules", ".bin");
    mkdirSync(bin, { recursive: true });
    symlinkSync(CLI, join(bin, "owl"));
    const env = { PATH: process.env["PATH"] ?? "", HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, ".claude") };
    const r = spawnSync(process.execPath, [join(bin, "owl"), "--tool=nope"], { env, encoding: "utf8", timeout: 30_000 });
    assert.equal(r.stdout, "Unknown tool. This tool takes no content.\n");
    assert.equal(r.status, 2);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("test_is_main_compares_real_paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "owl-entry-"));
  try {
    const link = join(dir, "owl");
    symlinkSync(CLI, link);
    const url = new URL("../../src/cli/cli.js", import.meta.url).href;
    assert.equal(isMain(url, link), true);
    assert.equal(isMain(url, CLI), true);
    assert.equal(isMain(url, join(dir, "missing")), false);
    assert.equal(isMain(url, undefined), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test_usage_implausible_is_a_known_reason", () => {
  assert.ok((REASONS as readonly string[]).includes("usage_implausible"));
  assert.equal(reasonOf({ reason_code: "usage_implausible" }), "usage_implausible");
});
