// The server's clock as the hook sees it (F20: windows use server time). The helper writes the offset it learned from the
// last heartbeat answer (`server_time` minus the device clock) to this plain, content-free file; the hook only reads it.
import { join } from "node:path";
import { readJson, writeJsonPrivate } from "../state/store.js";
/** A larger offset is a damaged file, not a clock: it is ignored. */
const MAX_OFFSET_MS = 7 * 24 * 60 * 60_000;
const file = (paths) => join(paths.root, "server-clock.json");
/** Written by the helper after each heartbeat. */
export function noteServerClock(paths, serverTimeMs, deviceNow) {
    writeJsonPrivate(file(paths), { offset_ms: serverTimeMs - deviceNow });
}
/** Milliseconds to add to the device clock; 0 when unknown. */
export function serverOffset(paths) {
    const v = readJson(file(paths), {}).offset_ms;
    return typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_OFFSET_MS ? v : 0;
}
