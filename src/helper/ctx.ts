// The helper's wiring (LLD section 4c "The helper"): the real Local on the Owl data folder, the HTTP Server, the spool
// Outbox and git, put together from the CLI context. The engine's project map is keyed by the choice's path: the keyed
// ref of each included project to its folder (paths stay on the device).
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { reportedFor } from "../jobs/reported.js";
import { findClaude, realRunner, runEnv } from "../run/launch.js";
import { ReviewWaitingStore } from "./review.js";
import type { Ctx } from "../cli/ctx.js";
import type { ProjectRefs } from "../cli/engine.js";
import { realGit, type GitExec } from "../git/log.js";
import { isProjectKey } from "../keystore/vault.js";
import { allChoices, labelsAnswered, pendingLabels, shownLabel, stopsFolder, type Choice } from "../project/choices.js";
import { isOff } from "../state/off.js";
import { Box, loadState, readJson, readState, writeJsonPrivate } from "../state/store.js";
import { saveOriginNames } from "../clean/learned.js";
import { originNames } from "./origin-names.js";
import { refProjects } from "./coverage.js";
import { ServerClock } from "./heartbeat.js";
import { Helper, type HelperDeps, type RunSetup } from "./main.js";
import { SpoolOutbox } from "./outbox.js";
import type { IncludedProject, Local } from "./ports.js";
import { HttpServer } from "./server.js";
import { HOUR_MS, lastClaimAt } from "../ask/claim.js";
import { noteServerClock, serverOffset } from "../ask/clock.js";
import { emailSetDir, readEmailOffer, saveEmailOffer, type EmailOffer } from "../ask/email.js";
import type { RunTemplates } from "../run/input.js";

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
    return box ? pendingLabels(box) : [];
  }

  labelsAnswered(sent: { root: string; set_at: string }[], answered: { root: string; label: string }[]): void {
    const box = this.box();
    if (box) labelsAnswered(box, sent, answered);
  }

  /** LLD 4d: one note per waiting folder, by its choice key; the others go. A note keeps the time it was first written. */
  noGitEmail(roots: string[], at: string): void {
    const box = this.box();
    if (!box) return;
    const dir = noGitEmailDir(this.ctx.paths.root);
    const keep = new Set<string>();
    for (const c of allChoices(box).filter((x) => roots.includes(x.path))) {
      const file = join(dir, c.key);
      const since = readJson<{ since?: unknown }>(file, {}).since;
      writeJsonPrivate(file, { since: typeof since === "string" ? since : at, label: shownLabel(c) });
      keep.add(c.key);
    }
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return; // no folder: no note to drop
    }
    for (const n of names) if (!keep.has(n) && !n.endsWith(".tmp")) rmSync(join(dir, n), { force: true });
  }

  /**
   * LLD 4e: the included folders whose git email question the person answered with an address (`notes/email-set/<choice
   * key>`, a flag only). A flag of a folder no longer included goes here.
   */
  emailPicks(): { root: string; key: string }[] {
    const box = this.box();
    if (!box) return [];
    const dir = emailSetDir(this.ctx.paths.root);
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((n) => !n.endsWith(".tmp"));
    } catch {
      return []; // the usual case: no folder
    }
    const choices = allChoices(box).filter((c) => c.included);
    return names.flatMap((n) => {
      const c = choices.find((x) => x.key === n);
      if (!c) rmSync(join(dir, n), { force: true });
      return c ? [{ root: c.path, key: c.key }] : [];
    });
  }

  dropEmailPick(key: string): void {
    if (/^[0-9a-f]{64}$/.test(key)) rmSync(join(emailSetDir(this.ctx.paths.root), key), { force: true });
  }

  /** LLD 4e (decision 1045): the GitHub addresses, sealed for the question; never in a plain file, never logged. */
  saveEmailOffer(offer: EmailOffer): void {
    const box = this.box();
    if (box) saveEmailOffer(box, offer);
  }

  choiceKey(root: string): string | undefined {
    const box = this.box();
    return box ? allChoices(box).find((c) => c.path === root)?.key : undefined;
  }

  /**
   * One note per included project, `notes/project-refs/<choice key>` = `{project_ref}` (the keyed job ref only, no label and
   * no path), so owl_status can match a job to the current project without the key store. Only projects this pass keyed are
   * written; a note goes once its project is no longer included (a folder only paused keeps its note).
   */
  projectRefNotes(refs: { root: string; ref: string; origin?: string }[]): void {
    const box = this.box();
    if (!box) return;
    const dir = projectRefsDir(this.ctx.paths.root);
    const included = allChoices(box).filter((c) => c.included);
    for (const c of included) {
      const r = refs.find((x) => x.root === c.path);
      const file = join(dir, c.key);
      if (r && readJson<{ project_ref?: unknown }>(file, {}).project_ref !== r.ref) writeJsonPrivate(file, { project_ref: r.ref });
      // the owner and repository of the origin, sealed, for the save tool's name screen (it runs no git itself)
      if (r) saveOriginNames(box, c.key, originNames(r.origin));
    }
    const keep = new Set(included.map((c) => c.key));
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return; // no folder: no note to drop
    }
    for (const n of names) if (!keep.has(n) && !n.endsWith(".tmp")) rmSync(join(dir, n), { force: true });
  }
}

/** owl_status's map from an included project to its job ref (decision 12-04, S3). */
export const projectRefsDir = (root: string): string => join(root, "notes", "project-refs");

/** The notes the hook shows when a project's git has no user.email (LLD 4d, contract "Local files"). */
export const noGitEmailDir = (root: string): string => join(root, "notes", "no-git-email");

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

/** The run templates (prompt/past.v1.txt and prompt/daily.v2.txt, part of the rules hash); undefined when the install is broken. */
export function runTemplates(): RunTemplates | undefined {
  try {
    const read = (name: string): string => readFileSync(new URL(`../../../prompt/${name}`, import.meta.url), "utf8");
    return { past: read("past.v1.txt"), daily: read("daily.v2.txt") };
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
 * The helper as the drain runs it: the real `claude` run, the run templates, Owl's own copy of the hourly items, the
 * person's GitHub addresses from the sealed offer (this Mac's defaults are added by the run) and the review box's store.
 * Undefined when a template is missing (a broken install runs nothing rather than a wrong prompt).
 */
export function productionWiring(ctx: Ctx): HelperWiring | undefined {
  const templates = runTemplates();
  if (templates === undefined) return undefined;
  const env = runEnv();
  const waiting = reviewStore(ctx);
  const reported = (root: string, from: string, to: string): string[] => {
    const box = Box.open(ctx.paths);
    const ref = box && allChoices(box).find((c) => c.path === root)?.ref;
    return box && ref ? reportedFor(box, ref, from, to) : [];
  };
  const addresses = (): string[] => {
    const box = Box.open(ctx.paths);
    return (box && box.who.installId === ctx.vault().install?.install_id && readEmailOffer(box)?.emails) || [];
  };
  return { run: { runner: realRunner, claude: () => findClaude(env), env, templates, reported, addresses }, ...(waiting ? { waiting } : {}) };
}
