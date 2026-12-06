import { readdirSync } from "node:fs";
import { readJson } from "../state/store.js";
// Words that name a folder in almost every project; replacing them would only damage the text.
const GENERIC = new Set(["src", "source", "lib", "libs", "app", "apps", "test", "tests", "docs", "doc", "build", "dist", "bin", "scripts", "config", "configs", "public", "static", "assets", "node_modules", "vendor", "web", "api", "server", "client", "backend", "frontend", "packages", "package", "main", "core", "utils", "tools", "infra", "data", "examples", "example", "hooks", "skills", "types", "models", "services", "components", "pages", "tmp", "temp", "work", "code", "project", "repo", "home", "users", "user"]);
export function usable(n) {
    return n.length >= 4 && !GENERIC.has(n.toLowerCase()) && /^[A-Za-z0-9._-]+$/.test(n);
}
const originFile = (box, key) => `origin-names/${box.name(key)}`;
/** Sealed, per project choice, written by the helper (the only part that runs git) and read by every name screen. */
export function saveOriginNames(box, key, names) {
    const old = box.read(originFile(box, key));
    if (old === undefined ? names.length === 0 : JSON.stringify(old.names) === JSON.stringify(names))
        return;
    box.write(originFile(box, key), { names });
}
export function readOriginNames(box, key) {
    const v = box.read(originFile(box, key))?.names;
    return Array.isArray(v) ? v.filter((x) => typeof x === "string" && usable(x)) : [];
}
/**
 * Names that identify the person's project or employer, learned locally and never sent (rule E2): the folder's base name and
 * its top-level folder names, by `readdir`, names only (LLD 4e: no file in the project is opened), and the owner and
 * repository of the origin as the helper last sealed them (`origin`).
 */
export async function learnNames(cwd, blocklist, origin = []) {
    const found = new Set(origin);
    if (cwd !== "") {
        try {
            for (const e of readdirSync(cwd, { withFileTypes: true }))
                if (e.isDirectory() && !e.name.startsWith("."))
                    found.add(e.name);
        }
        catch {
            // unreadable folder
        }
        found.add(cwd.split(/[\\/]/).filter(Boolean).pop() ?? "");
    }
    return { learned: [...found].filter(usable), blocklist: blocklist.filter((b) => b.trim().length >= 2) };
}
export function readBlocklist(file) {
    const v = readJson(file, []);
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
}
