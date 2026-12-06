// The rules hash (decision 201): SHA-256 over the sorted path and bytes of everything that shapes what Owl asks and is not
// covered by the build hash. The version and build-info are outside. The only implementation: scripts/rules-hash.mjs, the
// build and every record use it.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
/** Hooks, skills, the run prompts, the MCP declaration, the built MCP server, the form with its topics, and the hidden run's answer schema (LLD 4e). Absent ones are left out. */
export const RULES_INPUTS = ["hooks", "skills", "prompt", ".mcp.json", "dist/src/mcp", "dist/src/insight/form.js", "dist/src/insight/types.js", "dist/src/run/schema.js"];
export function rulesSha256(root = fileURLToPath(new URL("../..", import.meta.url))) {
    const files = (rel) => {
        const at = join(root, rel);
        if (!existsSync(at))
            return [];
        return statSync(at).isDirectory() ? readdirSync(at).flatMap((n) => files(`${rel}/${n}`)) : [rel];
    };
    const h = createHash("sha256");
    for (const rel of RULES_INPUTS.flatMap(files).sort()) {
        const bytes = readFileSync(join(root, rel));
        h.update(`${rel}\0${bytes.length}\0`).update(bytes); // the length keeps two files from reading as one
    }
    return h.digest("hex");
}
