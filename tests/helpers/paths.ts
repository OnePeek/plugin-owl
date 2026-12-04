import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The repo root, from a compiled test under dist/tests/<dir>/. */
export const repoRoot = (): string => fileURLToPath(new URL("../../../", import.meta.url));

/** The fake `security` and `secret-tool` (never the real OS key store; scripts/test-env.mjs puts them first on PATH too). */
export const fakeBin = (): string => join(repoRoot(), "tests", "helpers", "fake-bin");
/** A bare system PATH for a spawned Owl process, with the fake key store commands first, so no keychain dialog can open. */
export const SYS_PATH = `${fakeBin()}:/usr/bin:/bin`;
