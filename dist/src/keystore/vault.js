import { existsSync, readFileSync, rmSync } from "node:fs";
import { writeJsonPrivate } from "../state/store.js";
import { open, seal } from "./crypto.js";
export function readVault(file, master) {
    if (!existsSync(file))
        return {};
    try {
        const doc = JSON.parse(readFileSync(file, "utf8"));
        return JSON.parse(open(master, doc.v, "vault").toString("utf8"));
    }
    catch {
        return {};
    }
}
export function writeVault(file, master, v) {
    writeJsonPrivate(file, { v: seal(master, Buffer.from(JSON.stringify(v)), "vault") });
}
export function wipeVault(file) {
    rmSync(file, { force: true });
}
