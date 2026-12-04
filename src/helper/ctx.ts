// The helper's wiring (LLD section 4c "The helper"): the real Local on the Owl data folder, the HTTP Server, the spool
// Outbox and git, put together from the CLI context. The engine's project map is keyed by the choice's path: the keyed
// ref of each included project to its folder (paths stay on the device).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { reportedFor } from "../jobs/reported.js";
import { allChoices } from "../project/choices.js";
import { findClaude, realRunner, runEnv } from "../run/launch.js";
import { ReviewWaitingStore } from "./review.js";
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
import { HOUR_MS, lastClaimAt } from "../ask/claim.js";
import { noteServerClock, serverOffset } from "../ask/clock.js";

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

  /**
   * The next eligible hourly ask among included projects (LLD 4c heartbeat `next_insight_at`): an hour after each project's
   * last claim (the hooks' claim files), on the server clock; a time already past is now. None claimed yet: none given.
   */
  nextHourlyAt(): string | undefined {
    const box = this.box();
    if (!box || isOff(this.ctx.paths) || this.paused()) return undefined;
    const { state } = loadState(this.ctx.paths.stateFile);
    const now = this.ctx.now(); // the device clock, as the hooks' claims
    const next = box
      .readAll<Choice>("choices")
      .all.filter((c) => c.included && c.answered && !stopsFolder(state, c.path))
      .flatMap((c) => {
        const at = lastClaimAt(box, c.key);
        return at === undefined ? [] : [Math.max(at + HOUR_MS, now)];
      });
    if (next.length === 0) return undefined;
    return new Date(Math.min(...next) + serverOffset(this.ctx.paths)).toISOString();
  }

  noteServerClock(serverTimeMs: number, deviceNow: number): void {
    if (Number.isFinite(serverTimeMs)) noteServerClock(this.ctx.paths, serverTimeMs, deviceNow);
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
  return { paths: ctx.paths, local, server: new HttpServer(ctx), outbox, git, run: w.run, localNow: () => ctx.now(), ...(w.waiting ? { waiting: w.waiting } : {}) };
}

export const openHelper = (ctx: Ctx, w: HelperWiring): Helper => new Helper(helperDeps(ctx, w));

/** The run template (prompt/background.v1.txt, part of the rules hash); undefined when the install is broken. */
export function backgroundTemplate(): string | undefined {
  try {
    return readFileSync(new URL("../../../prompt/background.v1.txt", import.meta.url), "utf8");
  } catch {
    return undefined;
  }
}

/** The review box's store on the real folder, or undefined while the sealed store cannot be opened for this install. */
export function reviewStore(ctx: Ctx): ReviewWaitingStore | undefined {
  const box = Box.open(ctx.paths);
  return box && box.who.installId === ctx.vault().install?.install_id ? new ReviewWaitingStore(box, ctx.paths) : undefined;
}

/**
 * The helper as the drain runs it: the real `claude` run, the run template, Owl's own copy of the hourly items and the
 * review box's store. Undefined when the template is missing (a broken install runs nothing rather than a wrong prompt).
 */
export function productionWiring(ctx: Ctx): HelperWiring | undefined {
  const template = backgroundTemplate();
  if (template === undefined) return undefined;
  const env = runEnv();
  const waiting = reviewStore(ctx);
  const reported = (root: string, from: string, to: string): string[] => {
    const box = Box.open(ctx.paths);
    const ref = box && allChoices(box).find((c) => c.path === root)?.ref;
    return box && ref ? reportedFor(box, ref, from, to) : [];
  };
  return { run: { runner: realRunner, claude: () => findClaude(env), env, template, reported }, ...(waiting ? { waiting } : {}) };
}
