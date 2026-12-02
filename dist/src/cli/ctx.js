import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { buildInfo } from "../config.js";
import { ACCOUNT, openMasterKey } from "../keystore/os.js";
import { readVault, writeVault } from "../keystore/vault.js";
import { defaultPaths } from "../paths.js";
import { adapterFor } from "../adapters/index.js";
import { DEFAULT_TOOL } from "../adapters/types.js";
import { generateSoftwareKey, softwareSigner } from "../sign/keys.js";
import { Spool } from "../spool/index.js";
import { readJson, writeJsonPrivate } from "../state/store.js";
import { pickEnv, TOOL_HOME_ENV } from "../state/env.js";
import { realSummariser } from "../summarise/run.js";
/** The key entry of one tool's install. */
export function keyAccount(tool) {
    return tool === DEFAULT_TOOL ? ACCOUNT : `${ACCOUNT}-${tool}`;
}
export class ToolNotShipped extends Error {
}
export async function openCtx(over = {}) {
    const tool = over.tool ?? DEFAULT_TOOL;
    const adapter = adapterFor(tool);
    if (!adapter)
        throw new ToolNotShipped(tool);
    const paths = over.paths ?? defaultPaths(tool);
    const { store, key } = await openMasterKey(paths.root, over.platform, over.exec, keyAccount(tool));
    let sha;
    const c = {
        paths,
        master: key,
        keyStoreName: store.name,
        masterStore: store,
        spool: new Spool(paths.spoolFile, key),
        info: over.info ?? buildInfo(),
        now: over.now ?? Date.now,
        ...(over.fetchImpl ? { fetchImpl: over.fetchImpl } : {}),
        summariser: over.summariser ?? realSummariser(paths.workDir),
        tool,
        adapter,
        toolHome: over.toolHome ?? adapter.defaultHome(pickEnv(TOOL_HOME_ENV)),
        vault: () => readVault(paths.vaultFile, key),
        saveVault: (v) => writeVault(paths.vaultFile, key, v),
        signer: () => {
            const i = readVault(paths.vaultFile, key).install;
            return i ? softwareSigner({ alg: i.alg, privatePem: i.private_pem }) : undefined;
        },
        controls: () => readJson(paths.controlsFile, {}),
        saveControls: (v) => writeJsonPrivate(paths.controlsFile, v),
        buildSha256: () => (sha ??= computeBuildSha256()),
    };
    return c;
}
/** sha256 over the shipped files (sorted path + content hash), so the value a record carries is the hash of this very build (AIP-D6). */
export function computeBuildSha256(root = fileURLToPath(new URL("../..", import.meta.url))) {
    const h = createHash("sha256");
    const walk = (dir) => readdirSync(dir, { withFileTypes: true })
        .flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".js") ? [join(dir, e.name)] : []))
        .sort();
    try {
        for (const f of walk(join(root, "src")))
            h.update(f.slice(root.length)).update("\0").update(createHash("sha256").update(readFileSync(f)).digest());
    }
    catch {
        // an unbuilt tree hashes to the empty digest; the server rejects it as an unknown build
    }
    return h.digest("hex");
}
export { generateSoftwareKey };
