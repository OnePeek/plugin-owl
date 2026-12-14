// The `owl_status` tool (LLD 4d, D3): what Claude reports when the person asks about Owl. Read-only, no input, local files
// only: vault presence (never its content), controls, modes, the binding, the hooks' project choices, the plain job ledger,
// whether a written job is held for review (its waiting entry exists; never opened), the connect-ended note and the no-email notes. It never opens the key store, the encrypted
// spool or the network, and its answer holds no email and no path. Fixed lines; the state sentences come from words/state.
// This text is part of the rules hash.
import { existsSync } from "node:fs";
import type { Paths } from "../paths.js";
import { choiceOf, shownLabel, type Choice } from "../project/choices.js";
import { ancestors, projectOf, type Project } from "../project/key.js";
import { isOff } from "../state/off.js";
import { boundTo, Box, lastEnded, loadState, modeOf, noEmailNotes, projectKey, projectRefOf, readJson, readState, REST, type Mode } from "../state/store.js";
import { readJobs, waitsForReview, type Held, type JobView } from "../status/jobs.js";
import { heldForReview } from "../jobs/waiting.js";
import { formatRefusedWaiting } from "../status/report.js";
import { lastClaimAt, HOUR_MS } from "../ask/claim.js";
import type { Controls } from "../cli/ctx.js";
import { cmd } from "../words/commands.js";
import { blockedSentence, NOT_INCLUDED, PAST_WAITING_EMAIL, PAUSED_EVERYWHERE, PAUSED_HERE, shownWhy, STILL_STOPPED, UNFINISHED } from "../words/state.js";

export const STATUS_TOOL = {
  name: "owl_status",
  description: "Says whether OnePeek Owl is connected on this computer, whether this project is included, what Owl sent and what happens next, from Owl's local files. Read-only. Call it whenever the person asks anything about Owl or OnePeek's connection, and report what it says.",
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
} as const;

export const NOT_CONNECTED_TOOL = `OnePeek Owl is installed but not connected to OnePeek. The person connects by typing ${cmd("connect")}.`;
export const OFF_HERE = `Owl is off in this project. To start it here, type ${cmd("resume", { here: true })}.`;
export const OFF_EVERYWHERE = `Owl is off everywhere, so nothing is asked or sent. To start it, type ${cmd("resume")}.`;
export const ENV_OFF = "Owl is turned off on this computer (ONEPEEK_WORKLOG=off or Owl's off file), so nothing is asked or sent.";
/** Review is never offered by Claude (src/mcp/tool.ts): Owl's own note opens the box at a prompt. */
export const REVIEW_NEXT = "Owl opens the review box itself at the person's next message in that project, or in a new chat if this chat had it already. Do not offer the review or ask the person to wait for it.";
export const INSIGHTS_OFF = "Insights are off, so Owl sends no notes about your work. You can turn them on in OnePeek, on the Owl page.";

const DAY_MS = 24 * HOUR_MS;
const OPEN = new Set(["due", "running", "written", "queued"]);
const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const hhmm = (ms: number): string => new Date(ms).toISOString().slice(11, 16);
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export interface StatusInput {
  paths: Paths;
  /** The project Claude Code runs in (`CLAUDE_PROJECT_DIR`, else the server's own folder). */
  projectDir: string | undefined;
  now: number;
  home?: string;
}

/** The fixed lines of `owl_status`. Never throws: a file it cannot read counts as absent. */
export function owlStatus(s: StatusInput): string {
  const { paths, now } = s;
  if (existsSync(paths.removingFile)) return UNFINISHED;
  if (!existsSync(paths.vaultFile) || existsSync(paths.disconnectedFile)) {
    const why = lastEnded(paths.root);
    return why ? `${NOT_CONNECTED_TOOL}\nThe last sign-in page ended: ${shownWhy(why)}.` : NOT_CONNECTED_TOOL;
  }
  const lines = ["OnePeek Owl: connected to OnePeek on this computer."];
  const c = readJson<Controls>(paths.controlsFile, {});
  const p = s.projectDir ? projectOf(s.projectDir, ...(s.home ? [s.home] : [])) : undefined;
  let box: Box | undefined;
  try {
    box = Box.open(paths);
  } catch {
    box = undefined;
  }
  const choice = box && p ? choiceOf(box, p.key) : undefined;
  const jobs = readJobs(paths.root);
  const held = box ? heldForReview(box) : () => false;
  const included = choice?.included === true && choice.answered;
  lines.push(`This project: ${!p ? "none (Claude Code is not in a project folder)" : included ? `included as ${shownLabel(choice)}` : choice ? NOT_INCLUDED : "not asked yet; Owl asks in the next chat here"}.`);
  if (p && included && box) {
    const waits = noEmailNotes(paths.root).some((n) => n.key === p.key);
    lines.push(waits ? PAST_WAITING_EMAIL : `Past work: ${pastWords(pastJob(paths.root, p.key, box, choice, jobs), choice, now, held)}.`);
    const last = lastClaimAt(box, p.key);
    lines.push(`Next hourly note: ${last === undefined ? "after about an hour of work" : `after ${hhmm(Math.max(last + HOUR_MS, now))} UTC`} and 3 finished turns in a chat here.`);
  }
  const daily = jobs.filter((j) => j.kind === "daily" && OPEN.has(j.state) && j.next_try).map((j) => Math.max(Date.parse(j.next_try!), now)).filter(Number.isFinite);
  const nextDaily = daily.length ? Math.min(...daily) : (Math.floor(now / DAY_MS) + 1) * DAY_MS;
  lines.push(`Next daily report: ${utcDay(nextDaily)} ${hhmm(nextDaily)} UTC, at the first chat after that.`);
  const acked = (k: JobView["kind"][]): number => jobs.filter((j) => j.state === "acked" && k.includes(j.kind)).length;
  // a written job whose items wait for review waits for the person, not for a send (LLD 4c "Review box")
  const review = jobs.filter((j) => waitsForReview(j, held)).length;
  lines.push(`Sent (last 7 days): ${plural(acked(["hourly"]), "note", "notes")}, ${plural(acked(["daily", "past"]), "report", "reports")}. Waiting to send: ${jobs.filter((j) => (j.state === "written" && !waitsForReview(j, held)) || j.state === "queued").length}. Waiting for your review: ${review}.`);
  if (review > 0) lines.push(REVIEW_NEXT);
  const stop = blocking(s, c, p);
  if (stop) lines.push(stop);
  return lines.join("\n");
}

/** What stops Owl now, as one state sentence with its command; undefined when nothing does. */
function blocking(s: StatusInput, c: Controls, p: Project | undefined): string | undefined {
  const { paths, now } = s;
  const blocked = blockedSentence(c, formatRefusedWaiting(c, now));
  if (blocked) return blocked;
  if (c.blocked === "scope" || c.blocked === "bug") return `OnePeek refused Owl's requests (${c.blocked === "scope" ? "token scope" : (c.last_error ?? "error")}). Nothing is sent: update Owl.`;
  if (isOff(paths)) return ENV_OFF;
  const { state, bad } = loadState(paths.stateFile);
  if (bad) return STILL_STOPPED;
  const global = readState(paths.stateFile).global;
  if (global === "off") return OFF_EVERYWHERE;
  if (global !== "on") return PAUSED_EVERYWHERE;
  if (p) {
    const here: Mode[] = ancestors(p.path).flatMap((x) => state.projects[projectKey(x)] ?? []);
    const mode = here.find((m) => m !== "on") ?? (here.length === 0 && Object.keys(state.projects).length > 0 ? modeOf(state.projects, REST) : "on");
    if (mode === "paused") return PAUSED_HERE;
    if (mode === "off") return OFF_HERE;
  }
  if (boundTo(paths)?.consent === false) return INSIGHTS_OFF;
  if ((c.failures ?? 0) > 0 && (c.next_attempt_at ?? 0) > now) return `Not sending: sends failing: ${c.last_error && /^[a-z0-9_]{1,64}$/.test(c.last_error) ? c.last_error : "unavailable"}. Owl tries again on its own.`;
  return undefined;
}

/**
 * This project's past job. The helper's project-ref note maps the choice key to the ledger's keyed ref; without it (an
 * older helper) a job is matched by its window: a past window ends on the day the project was included. With one included
 * project every past job is its own.
 */
function pastJob(root: string, key: string, box: Box, c: Choice, jobs: JobView[]): JobView | undefined {
  const past = jobs.filter((j) => j.kind === "past");
  const ref = projectRefOf(root, key);
  if (ref !== undefined) {
    const mine = past.filter((j) => j.project_ref === ref);
    return mine.find((j) => OPEN.has(j.state)) ?? mine[0];
  }
  const day = utcDay(c.at);
  const same = past.filter((j) => j.window.to === day);
  if (same.length > 0) return same.find((j) => OPEN.has(j.state)) ?? same[0];
  const includedCount = box.list("choices").length;
  return includedCount === 1 && past.length === 1 ? past[0] : undefined;
}

function pastWords(j: JobView | undefined, c: Choice, now: number, held: Held): string {
  if (!j) return now - c.at > 7 * DAY_MS ? "done" : "not started yet; Owl starts it at its next pass";
  if (waitsForReview(j, held)) return "written; some highlights wait for your review";
  if (j.state === "due" || j.state === "running" || j.state === "written" || j.state === "queued") return j.state === "due" && j.next_try && Date.parse(j.next_try) > now ? `waiting until ${utcDay(Date.parse(j.next_try))} ${hhmm(Date.parse(j.next_try))} UTC to try again` : "running now";
  if (j.state === "acked") return "done";
  if (j.state === "gave_up") return `not done: Owl gave up (${j.reason ?? j.last_error ?? "unknown"})`;
  return "not done: the report was dropped";
}
