import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_TOOL } from "./adapters/types.js";
import { identity } from "./config.js";
export function pathsFor(root, sharedOffFile = join(root, "off")) {
    return {
        root,
        queueDir: join(root, "queue"),
        spoolFile: join(root, "spool", "spool.jsonl"),
        stateFile: join(root, "state.json"),
        consentFile: join(root, "consent.json"),
        setupLog: join(root, "setup.log"),
        controlsFile: join(root, "controls.json"),
        vaultFile: join(root, "vault.enc"),
        policyDir: join(root, "policy"),
        lockFile: join(root, "helper.lock"),
        workDir: join(root, "work"),
        keyStoreFile: join(root, "keystore.json"),
        askedFile: join(root, "asked"),
        connectingDir: join(root, "connecting"),
        disconnectedFile: join(root, "disconnected"),
        removingFile: join(root, "removing"),
        sharedOffFile,
        jobsDir: join(root, "jobs"),
        helperDir: join(root, "helper"),
    };
}
/**
 * One install is one tool on one device (decision 196): each tool has its own root, so its own key, vault, chain, spool and
 * consent. The default tool keeps the root it had before decision 196, so an existing install carries on unchanged.
 */
export function defaultPaths(tool = DEFAULT_TOOL) {
    // `~/.onepeek/worklog` in prod; `worklog-preprod` / `worklog-local` elsewhere: one env never reads another's data (T254)
    const base = join(homedir(), ".onepeek", identity().dataDir);
    return pathsFor(tool === DEFAULT_TOOL ? base : join(base, "tools", tool), join(base, "off"));
}
