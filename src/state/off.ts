import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Paths } from "../paths.js";

/**
 * AIP-C1: DO_NOT_TRACK=1, ONEPEEK_WORKLOG=off, or the file flag ~/.onepeek/worklog/off turn everything off, for every tool's
 * install (decision 196); a flag in one install's own root turns off only that install.
 */
export function isOff(paths: Paths, env: NodeJS.ProcessEnv = process.env): boolean {
  return envOff(env) || flagOff(paths);
}

/** Off by the environment of this process: then not even the note that keeps a chat silent is saved. */
export const envOff = (env: NodeJS.ProcessEnv = process.env): boolean => env["DO_NOT_TRACK"] === "1" || env["ONEPEEK_WORKLOG"] === "off";

export const flagOff = (paths: Paths): boolean => existsSync(paths.sharedOffFile) || existsSync(join(paths.root, "off"));
