// Is this module the program node was started with? Compares real paths on both sides: `npx @onepeek/owl` (and any
// npm bin) starts node through a symlink in `node_modules/.bin`, so `process.argv[1]` is the link while
// `import.meta.url` is the resolved file. A plain string compare would make the command do nothing.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function isMain(moduleUrl: string, argv1: string | undefined = process.argv[1]): boolean {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}
