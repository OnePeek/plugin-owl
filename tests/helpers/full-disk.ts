// A real small disk that is really full: a throwaway APFS image, made without admin rights, put away again whatever happens.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Disk {
  dir: string;
  /** Not one more byte, not even an empty file. */
  fill(): void;
  free(): void;
  end(): void;
}

const hdiutil = (...args: string[]): void => void execFileSync("/usr/bin/hdiutil", args, { stdio: "pipe", timeout: 60_000 });

export const CAN_MAKE_DISK = process.platform === "darwin";

export function makeDisk(): Disk {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "owl-disk-")));
  const dir = join(home, "disk");
  mkdirSync(dir);
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    process.off("exit", end);
    for (let n = 0; ; n++) {
      try {
        hdiutil("detach", dir, "-force");
        break;
      } catch (e) {
        if (n >= 5) throw new Error(`the test disk ${dir} is still there`, { cause: e });
      }
    }
    rmSync(home, { recursive: true, force: true });
  };
  try {
    hdiutil("create", "-size", "24m", "-fs", "APFS", "-volname", "owl-test", "-type", "UDIF", join(home, "i.dmg"));
    process.once("exit", end); // also when a test breaks off
    hdiutil("attach", join(home, "i.dmg"), "-nobrowse", "-mountpoint", dir);
  } catch (e) {
    try {
      hdiutil("detach", dir, "-force");
    } catch {
      // it was never there
    }
    ended = true;
    process.off("exit", end);
    rmSync(home, { recursive: true, force: true });
    throw e;
  }
  const fill = (): void => {
    let n = 0;
    for (let size = 65_536; size >= 1; size >>= 1) {
      try {
        for (;;) writeFileSync(join(dir, `fill${size}-${n++}`), Buffer.alloc(size));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOSPC") throw e;
      }
    }
  };
  const free = (): void => {
    for (const n of readdirSync(dir)) if (n.startsWith("fill")) rmSync(join(dir, n), { force: true });
  };
  return { dir, fill, free, end };
}
