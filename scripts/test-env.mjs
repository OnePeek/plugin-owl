// Runs `node --test <args>` with a throwaway HOME, USERPROFILE and CLAUDE_CONFIG_DIR, so no test can read or write the
// person's own ~/.claude*, ~/.onepeek or the OS key store entries tied to the real home. The folder is removed afterwards.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const home = realpathSync(mkdtempSync(join(tmpdir(), "owl-test-home-")));
const cfg = join(home, ".claude");
mkdirSync(cfg, { recursive: true });
const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: cfg };

const cleanup = () => rmSync(home, { recursive: true, force: true });
const child = spawn(process.execPath, ["--test", ...process.argv.slice(2)], { env, stdio: "inherit" });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("exit", (code, signal) => {
  cleanup();
  process.exit(code ?? (signal ? 1 : 0));
});
