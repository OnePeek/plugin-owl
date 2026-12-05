// The stable home of the running build (`~/.onepeek/owl/<version>/`). `npx @onepeek/owl setup` runs from npm's cache, which
// npm may clear at any time, so setup copies the files the hooks and the helper need there and points every hook command
// at the copy. A newer setup switches the hooks to its own copy; copies no hook points at any more are removed.
import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";

/** What the hooks and the helper read at run time: the compiled code, its build info, and what the rules hash covers (src/rules.ts). */
const PARTS = [["dist", "src"], ["dist", "build-info.json"], ["hooks"], ["skills"], ["prompt"], [".mcp.json"], ["package.json"]] as const;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,31}$/;

export function owlBase(home: string = homedir()): string {
  return join(home, ".onepeek", "owl");
}

const same = (a: string, b: string): boolean => {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
};

/**
 * Copies the build at `runRoot` to `<base>/<version>/` (replacing an earlier copy of the same version) and returns that
 * folder. When the build already runs from there, nothing is copied.
 */
export function deployBuild(runRoot: string, base: string, version: string): string {
  if (!VERSION.test(version)) throw new Error("bad version");
  const dir = join(base, version);
  if (same(runRoot, dir)) return dir;
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const tmp = join(base, `.${version}.${process.pid}.tmp`);
  rmSync(tmp, { recursive: true, force: true });
  for (const p of PARTS) {
    const from = join(runRoot, ...p);
    if (existsSync(from)) cpSync(from, join(tmp, ...p), { recursive: true });
  }
  rmSync(dir, { recursive: true, force: true });
  renameSync(tmp, dir);
  return dir;
}

/** Removes every copy under `base` that no hook command in `commands` points into (the copy in use is kept). */
export function pruneCopies(base: string, commands: readonly string[]): void {
  let names: string[];
  try {
    names = readdirSync(base);
  } catch {
    return;
  }
  for (const n of names) {
    const dir = join(base, n);
    if (!commands.some((c) => c.includes(dir + sep))) rmSync(dir, { recursive: true, force: true });
  }
}
