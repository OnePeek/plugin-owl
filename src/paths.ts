import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_TOOL, type ToolId } from "./adapters/types.js";
import { identity } from "./config.js";

/** Every local path the plugin uses, under one user-only root (LLD §7). `root` is injectable for tests. */
export interface Paths {
  root: string;
  queueDir: string;
  spoolFile: string;
  stateFile: string;
  /** Written by builds before decision 198 (the terminal answer); only removed now, by uninstall. */
  consentFile: string;
  /** What setup did (files written, per-tool notes), so the terminal stays at one line (UC-PLG-001 step 6). */
  setupLog: string;
  controlsFile: string;
  vaultFile: string;
  policyDir: string;
  lockFile: string;
  workDir: string;
  /** Which master-key store this device chose at first use (never a secret). */
  keyStoreFile: string;
  /** AIP-C3: exists once sign-in was started for this install, so the browser never opens by itself again. */
  askedFile: string;
  /** One file per connect run that waits for the browser: named after its attempt, holding only its page's URL. */
  connectingDir: string;
  /** Exists after `uninstall` (holds only the time): nothing is recorded or opened until a reconnect or a reinstall. */
  disconnectedFile: string;
  /** Exists (empty) while `uninstall` deletes the key; if it was cut off there, the next disconnect or connect finishes it. */
  removingFile: string;
  /** AIP-C1: the one flag file that turns every tool's capture off (`~/.onepeek/worklog/off`), whichever root this is. */
  sharedOffFile: string;
  /** Owl v3 job ledger (LLD section 4c): one plain, content-free file per job. */
  jobsDir: string;
  /** Owl v3 helper: its machine lock and the plain, content-free state files the hooks read (status, clock, caps). */
  helperDir: string;
}

export function pathsFor(root: string, sharedOffFile: string = join(root, "off")): Paths {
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
export function defaultPaths(tool: ToolId = DEFAULT_TOOL): Paths {
  // `~/.onepeek/worklog` in prod; `worklog-preprod` / `worklog-local` elsewhere: one env never reads another's data (T254)
  const base = join(homedir(), ".onepeek", identity().dataDir);
  return pathsFor(tool === DEFAULT_TOOL ? base : join(base, "tools", tool), join(base, "off"));
}
