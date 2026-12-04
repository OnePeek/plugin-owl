// Runs `node --test <args>` with a throwaway HOME, USERPROFILE and CLAUDE_CONFIG_DIR, so no test can read or write the
// person's own ~/.claude*, ~/.onepeek or the OS key store entries tied to the real home. The folder is removed afterwards.
// A fake `security` and `secret-tool` (tests/helpers/fake-bin) go first on PATH, so a test that does not inject its own key
// store never runs the real one (no keychain dialog on the developer's screen). Each fake call is logged, and the count is
// printed at the end.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const home = realpathSync(mkdtempSync(join(tmpdir(), "owl-test-home-")));
const cfg = join(home, ".claude");
mkdirSync(cfg, { recursive: true });
const fakeBin = fileURLToPath(new URL("../tests/helpers/fake-bin", import.meta.url));
const keystoreLog = join(home, "fake-keystore-calls.log");
const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: cfg, PATH: `${fakeBin}${delimiter}${process.env.PATH ?? ""}`, OWL_FAKE_KEYSTORE_LOG: keystoreLog };

const cleanup = () => rmSync(home, { recursive: true, force: true });
const child = spawn(process.execPath, ["--test", ...process.argv.slice(2)], { env, stdio: "inherit" });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code, signal) => {
  const count = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).length : 0);
  // the product passes only PATH and HOME to the key store command, so most calls log under this HOME
  const calls = count(keystoreLog) + count(join(home, ".fake-keystore", "calls.log"));
  console.log(`test-env: ${calls} key store call(s) went to the fake security/secret-tool (${fakeBin})`);
  cleanup();
  process.exit(code ?? (signal ? 1 : 0));
});
