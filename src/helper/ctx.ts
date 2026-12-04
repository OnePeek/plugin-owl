// The helper's wiring (LLD section 4c "The helper"): the real Local on the Owl data folder, the HTTP Server, the spool
// Outbox and git, put together from the CLI context. The engine's project map is keyed by the choice's path: the keyed
// ref of each included project to its folder (paths stay on the device).
import { join } from "node:path";
import type { Ctx } from "../cli/ctx.js";
import type { ProjectRefs } from "../cli/engine.js";
import { realGit, type GitExec } from "../git/log.js";
import { isProjectKey } from "../keystore/vault.js";
import { stopsFolder, type Choice } from "../project/choices.js";
import { isOff } from "../state/off.js";
import { Box, loadState, readState } from "../state/store.js";
import { refProjects } from "./coverage.js";
import { ServerClock } from "./heartbeat.js";
import { labelsAnswered, pendingLabels } from "./labels.js";
import { Helper, type HelperDeps, type RunSetup } from "./main.js";
import { SpoolOutbox } from "./outbox.js";
import type { IncludedProject, Local } from "./ports.js";
import { HttpServer } from "./server.js";

/** The real Local: the vault, the sealed choices and labels, and the plain mode files. Reads fresh on every call. */
export class CtxLocal implements Local {
  readonly pluginVersion: string;
  constructor(private readonly ctx: Ctx) {
    this.pluginVersion = ctx.info.pluginVersion;
  }

  /** Open only while the install in the vault is the one Connect bound and consent is yes. */
  private box(): Box | undefined {
    const box = Box.open(this.ctx.paths);
    const install = this.ctx.vault().install?.install_id;
    return box && install && box.who.installId === install ? box : undefined;
  }

  identity(): { account_ref: string; install_id: string } | undefined {
    const box = this.box();
    return box ? { account_ref: box.who.accountId, install_id: box.who.installId } : undefined;
  }

  projectKey(): string | undefined {
    const k = this.ctx.vault().project_key;
    return isProjectKey(k) ? k : undefined;
  }

  saveProjectKey(key: string): void {
    if (!isProjectKey(key)) return;
    this.ctx.saveVault({ ...this.ctx.vault(), project_key: key });
  }

  /** Included (an answered Yes), not off, not stopped by a folder mode. `included_on` is the choice's day on the server clock. */
  projects(): IncludedProject[] {
    const box = this.box();
    if (!box || isOff(this.ctx.paths)) return [];
    const { state, bad } = loadState(this.ctx.paths.stateFile);
    if (bad) return [];
    const clock = ServerClock.in(this.ctx.paths.helperDir);
    const offset = clock.known() ? clock.now() - Date.now() : 0;
    return box
      .readAll<Choice>("choices")
      .all.filter((c) => c.included && c.answered && !stopsFolder(state, c.path))
      .map((c) => ({ root: c.path, included_on: new Date(c.at + offset).toISOString().slice(0, 10) }));
  }

  paused(): boolean {
    return readState(this.ctx.paths.stateFile).global !== "on";
  }

  /** The hourly claim lives in the hooks' files (src/ask); until it is joined here, no hourly time is given. */
  nextHourlyAt(): string | undefined {
    return undefined;
  }

  pendingLabels(): { root: string; label: string; set_at: string }[] {
    const box = this.box();
    return box ? pendingLabels(box).map(({ root, label, set_at }) => ({ root, label, set_at })) : [];
  }

  labelsAnswered(sent: { root: string; set_at: string }[], answered: { root: string; label: string }[]): void {
    const box = this.box();
    if (box) labelsAnswered(box, sent, answered);
  }
}

/** The engine's project map: keyed ref of each included project to its choice's path. Empty until a project key is known. */
export async function projectRefs(local: Local, git: GitExec): Promise<ProjectRefs> {
  const key = local.projectKey();
  if (!key) return new Map();
  return new Map((await refProjects(local, git, key)).map((p) => [p.ref, p.root]));
}

export interface HelperWiring {
  /** The background run's ports (the run template and Owl's copy of reported items come from the caller). */
  run: RunSetup;
  git?: GitExec;
  waiting?: HelperDeps["waiting"];
}

/** The helper's ports on the real Owl data folder. */
export function helperDeps(ctx: Ctx, w: HelperWiring): HelperDeps {
  const git = w.git ?? realGit;
  const local = new CtxLocal(ctx);
  const outbox = new SpoolOutbox({ ctx, refs: () => projectRefs(local, git), listFile: join(ctx.paths.helperDir, "outbox.json") });
  return { paths: ctx.paths, local, server: new HttpServer(ctx), outbox, git, run: w.run, ...(w.waiting ? { waiting: w.waiting } : {}) };
}

export const openHelper = (ctx: Ctx, w: HelperWiring): Helper => new Helper(helperDeps(ctx, w));
