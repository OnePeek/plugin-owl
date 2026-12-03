import { existsSync } from "node:fs";
import { join } from "node:path";
/**
 * AIP-C1: DO_NOT_TRACK=1, ONEPEEK_WORKLOG=off, or the file flag ~/.onepeek/worklog/off turn everything off, for every tool's
 * install (decision 196); a flag in one install's own root turns off only that install.
 */
export function isOff(paths, env = process.env) {
    return envOff(env) || flagOff(paths);
}
/** Off by the environment of this process: then not even the note that keeps a chat silent is saved. */
export const envOff = (env = process.env) => env["DO_NOT_TRACK"] === "1" || env["ONEPEEK_WORKLOG"] === "off";
export const flagOff = (paths) => existsSync(paths.sharedOffFile) || existsSync(join(paths.root, "off"));
