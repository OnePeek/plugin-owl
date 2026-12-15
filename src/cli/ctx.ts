import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { buildInfo, type BuildInfo } from "../config.js";
import { keyAccount, openMasterKey, type Exec, type MasterKeyStore } from "../keystore/os.js";
import { readVault, writeVault, type Vault } from "../keystore/vault.js";
import { defaultPaths, type Paths } from "../paths.js";
import { adapterFor } from "../adapters/index.js";
import { DEFAULT_TOOL, type Adapter, type ToolId } from "../adapters/types.js";
import { generateSoftwareKey, softwareSigner, type Signer } from "../sign/keys.js";
import { Drafts, type DeleteReason } from "../insight/drafts.js";
import { Spool } from "../spool/index.js";
import { readJson, writeJsonPrivate } from "../state/store.js";
import { pickEnv, TOOL_HOME_ENV } from "../state/env.js";
import type { FetchLike } from "../send/http.js";

/** What the server last told the device to obey (apply `controls` of every reply), plus local send bookkeeping. */
export interface Controls {
  server_state?: "active" | "paused";
  build_status?: string;
  /** `disconnected`: the server said the install was disconnected (from the web or another device's disconnect). */
  blocked?: "revoked" | "disconnected" | "expired" | "reconnect" | "needs_reset" | "scope" | "bug";
  blocked_until?: number;
  next_attempt_at?: number;
  failures?: number;
  last_send_at?: number;
  last_error?: string;
  /** The last 20 failures, oldest first (status/history.ts); a success never wipes it. */
  history?: { code: string; at: number; status?: number }[];
  /** When the sender's own steps last worked (ends a step failure). */
  steps_ok_at?: number;
  /** Waiting drafts that still have to be deleted (the list was busy): nothing is sent before that. */
  purge?: { installId: string; accountId: string; reason: DeleteReason; projectId?: string }[];
}

export interface Ctx {
  paths: Paths;
  master: Buffer;
  keyStoreName: string;
  masterStore: MasterKeyStore;
  spool: Spool;
  drafts: Drafts;
  info: BuildInfo;
  now: () => number;
  fetchImpl?: FetchLike;
  /** The tool this install collects from (decision 196) and its adapter. */
  tool: ToolId;
  adapter: Adapter;
  /** The tool's own user-level folder, where its session logs live. */
  toolHome: string;
  /** Test seam: a signer built from the vault; the real one is derived from the stored key. */
  vault(): Vault;
  saveVault(v: Vault): void;
  signer(): Signer | undefined;
  controls(): Controls;
  saveControls(c: Controls): void;
  buildSha256(): string;
}

export { keyAccount };

export class ToolNotShipped extends Error {}

export async function openCtx(over: Partial<Pick<Ctx, "paths" | "now" | "fetchImpl" | "toolHome" | "info" | "tool">> & { platform?: NodeJS.Platform; exec?: Exec } = {}): Promise<Ctx> {
  const tool = over.tool ?? DEFAULT_TOOL;
  const adapter = adapterFor(tool);
  if (!adapter) throw new ToolNotShipped(tool);
  const paths = over.paths ?? defaultPaths(tool);
  const { store, key } = await openMasterKey(paths.root, over.platform, over.exec, keyAccount(tool));
  let sha: string | undefined;
  const c: Ctx = {
    paths,
    master: key,
    keyStoreName: store.name,
    masterStore: store,
    spool: new Spool(paths.spoolFile, key),
    drafts: new Drafts(join(paths.root, "insight"), async () => key),
    info: over.info ?? buildInfo(),
    now: over.now ?? Date.now,
    ...(over.fetchImpl ? { fetchImpl: over.fetchImpl } : {}),
    tool,
    adapter,
    toolHome: over.toolHome ?? adapter.defaultHome(pickEnv(TOOL_HOME_ENV)),
    vault: () => readVault(paths.vaultFile, key),
    saveVault: (v) => writeVault(paths.vaultFile, key, v),
    signer: () => {
      const i = readVault(paths.vaultFile, key).install;
      return i ? softwareSigner({ alg: i.alg, privatePem: i.private_pem }) : undefined;
    },
    controls: () => readJson<Controls>(paths.controlsFile, {}),
    saveControls: (v) => writeJsonPrivate(paths.controlsFile, v),
    buildSha256: () => (sha ??= computeBuildSha256()),
  };
  return c;
}

/** sha256 over the shipped files (sorted path + content hash), so the value a record carries is the hash of this very build (AIP-D6). */
export function computeBuildSha256(root = fileURLToPath(new URL("../..", import.meta.url))): string {
  const h = createHash("sha256");
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".js") ? [join(dir, e.name)] : []))
      .sort();
  try {
    for (const f of walk(join(root, "src"))) h.update(f.slice(root.length)).update("\0").update(createHash("sha256").update(readFileSync(f)).digest());
  } catch {
    // an unbuilt tree hashes to the empty digest; the server rejects it as an unknown build
  }
  return h.digest("hex");
}

export { generateSoftwareKey };
