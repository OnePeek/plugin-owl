import { existsSync } from "node:fs";
/** True when 0.1.0 left files that migrate.ts wipes. 0.2.0 writes none of them. */
export function hasOldFiles(paths) {
    return [paths.queueDir, paths.workDir, paths.consentFile].some((f) => existsSync(f));
}
