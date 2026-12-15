// The asking half of the hook. Any failure is silent, and a hook that overlaps a disconnect leaves nothing behind.
import { existsSync } from "node:fs";
import { endUndrawn, itemQuestion, itemsAnswered, itemsShown, lastBatch } from "../ask/items.js";
import { askNow } from "../ask/stop.js";
import { internalRun, quickSkip } from "../ask/hourly.js";
import { takeSaved } from "../ask/line.js";
import { emailAnswered, emailAsk, isEmailBox } from "../ask/email.js";
import { reviewAtPrompt } from "../ask/review.js";
import { chatAllowed, notePassing, noteTime, noteVisit, sessionDir, sweepChats } from "../ask/session.js";
import { quiet } from "../ask/token.js";
import { choiceOf, folderOff, projectAllowed, setChoice, endYes, yesMayStand } from "../project/choices.js";
import { placesOf, projectOf, treeOf, type Project } from "../project/key.js";
import { answersOf, boxAnswered, boxShown, callId, HEADER, inputQuestions, sameQuestion, startNote, isYes, type BoxQuestion, type Note } from "../project/question.js";
import type { Paths } from "../paths.js";
import { envOff, flagOff } from "../state/off.js";
import { Box, dropOpen, endIfDisconnected, saveOrder, stopAll, wipeAsk } from "../state/store.js";
import { cmd, PROJECTS_CMD } from "../words/commands.js";

export interface HookOut {
  systemMessage?: string;
  /** Stop only: Claude goes on in the same turn and answers `reason` (decision 621). */
  decision?: "block";
  reason?: string;
  hookSpecificOutput?: { hookEventName: string; additionalContext?: string; permissionDecision?: "deny"; permissionDecisionReason?: string };
  /** Not printed: an answer about waiting items is there for the background helper. */
  helper?: true;
}

const CHANGED = "This is not the box OnePeek Owl offered. Call AskUserQuestion with exactly the input from the save_insight reply and no answers in it, or leave it.";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export function onAsk(ev: Record<string, unknown>, paths: Paths, canAsk: boolean, now = Date.now()): HookOut | undefined {
  if (internalRun()) return undefined; // Owl's own background run (F6): not even a note
  const box = Box.open(paths);
  const sid = str(ev["session_id"]);
  if (!ID.test(sid)) return undefined;
  const closed = ev["hook_event_name"] === "PostToolUse" && ev["tool_name"] === "AskUserQuestion" && canAsk ? owlNo(ev) : undefined;
  if (!box || envOff()) return closed && signedIn(paths) ? told(closed, UNKNOWN_YES) : undefined;
  try {
    if (quiet(paths)) {
      passing(box, ev, sid);
      return closed && lostWhileQuiet(box, sid, ev, closed);
    }
    return act(box, ev, sid, canAsk, now);
  } finally {
    if (existsSync(paths.removingFile) || existsSync(paths.disconnectedFile) || !existsSync(paths.vaultFile)) wipeAsk(paths);
    endIfDisconnected(paths); // nor an order
  }
}

/** Off or paused: nothing is asked; only what keeps this chat silent later is noted, without its folder. */
function passing(box: Box, ev: Record<string, unknown>, sid: string): void {
  if (flagOff(box.paths)) dropOpen(box.paths.root); // a flag file comes without `changeState`
  if (ev["tool_name"] !== undefined) return;
  const cwd = str(ev["cwd"]).slice(0, 1024);
  notePassing(box, sid, projectOf(cwd), placesOf(cwd));
}

/** Which of Owl's boxes the person said no in, by its wording alone. A dismissed box is none. */
function owlNo(ev: Record<string, unknown>): "project" | "item" | undefined {
  const answers = answersOf(ev) ?? {};
  const starts = { project: "Include logging work in ", item: itemQuestion("").question.slice(0, -1) };
  for (const q of inputQuestions(ev["tool_input"])) {
    const { header, question } = (q ?? {}) as Record<string, unknown>;
    const said = answers[str(question)];
    if (header !== HEADER || typeof said !== "string" || isYes(said)) continue;
    for (const k of ["project", "item"] as const) if (str(question).startsWith(starts[k])) return k;
  }
  return undefined;
}

const signedIn = (paths: Paths): boolean => existsSync(paths.vaultFile) && !existsSync(paths.removingFile) && !existsSync(paths.disconnectedFile);

const UNKNOWN_YES = `If you said Yes to this project before, that Yes may still count. To turn it off, untick it with ${PROJECTS_CMD}; to stop Owl everywhere, type ${cmd("pause")}.`;
const YES_GONE = "Your earlier Yes was removed, so this project is off.";
const YES_STUCK = `Your earlier Yes could not be removed, so Owl is paused everywhere and nothing is sent. Free some space and untick this project with ${PROJECTS_CMD} before you type ${cmd("resume")}.`;

/** A No that was not recorded is never silent. */
function told(what: "project" | "item", then: string): HookOut {
  const item = "This text is not sent without your Yes.";
  return { systemMessage: `OnePeek Owl: your No to this question was not saved. ${what === "item" ? item : then}` };
}

/** Owl is paused or off, so no answer is saved. A Yes can still be removed. */
function lostWhileQuiet(box: Box, sid: string, ev: Record<string, unknown>, what: "project" | "item"): HookOut | undefined {
  const no = noOverYes(box, sid, ev);
  if (no) return told(what, endYes(box, no.project.key, choiceOf(box, no.project.key)?.ref) ? YES_GONE : (stopAll(box.paths) ? YES_STUCK : UNKNOWN_YES));
  return what === "item" ? told(what, "") : unheard(box, sid);
}

/** A No in a box that does not count: the project this chat was asked about, unless it is off by a choice already. */
function unheard(box: Box, sid: string): HookOut | undefined {
  const q = box.read<{ kind: string; project: Project }>(`${sessionDir(box, sid)}/question`);
  if (q?.kind !== "project" && q?.kind !== "name") return told("project", UNKNOWN_YES);
  if (choiceOf(box, q.project.key)?.included === false) return undefined;
  return told("project", yesMayStand(box, q.project.key) ? `Only the first box in a chat counts, so your earlier Yes still counts. To turn this project off, untick it with ${PROJECTS_CMD}.` : `This project is off, because there is no Yes to it. To choose on a page, type ${PROJECTS_CMD}.`);
}

interface No {
  project: Project;
  /** The exact word No, not a free answer. */
  word: boolean;
}

/** The person's No in this very box, over a Yes. Without a note that the box was shown (it could not be saved) it counts too. */
function noOverYes(box: Box, sid: string, ev: Record<string, unknown>): No | undefined {
  const dir = sessionDir(box, sid);
  const q = box.read<{ kind: string; ask: BoxQuestion; project: Project }>(`${dir}/question`);
  const qs = inputQuestions(ev["tool_input"]);
  const answers = answersOf(ev);
  if (q?.kind !== "project" || !answers || !callId(ev) || qs.length !== 1 || !sameQuestion(qs[0], q.ask)) return undefined;
  const shown = box.read<{ call: string }>(`${dir}/shown`)?.call ?? callId(ev);
  const said = Object.keys(answers).length === 1 ? answers[q.ask.question] : undefined;
  if (shown !== callId(ev) || isYes(said) || !yesMayStand(box, q.project.key)) return undefined;
  return { project: q.project, word: said === "No" };
}

function orderDelete(box: Box, ref: string | undefined): void {
  try {
    if (ref) saveOrder(box.paths, { installId: box.who.installId, accountId: box.who.accountId, reason: "project_off", projects: [ref] });
  } catch {
    // the No stands, so its work is not sent; the helper deletes it
  }
}

/** A No never gets lost silently: when it cannot be saved, the Yes is removed, and the person is told. */
function answered(box: Box, sid: string, ev: Record<string, unknown>, now: number): HookOut | undefined {
  const no = noOverYes(box, sid, ev);
  const old = no && choiceOf(box, no.project.key);
  let failed = false;
  let note: Note | undefined;
  try {
    note = boxAnswered(box, sid, ev, now);
  } catch (e) {
    if (!no) throw e;
    failed = true;
  }
  if (!no) {
    const out: HookOut = note?.context ? { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: note.context } } : note?.line ? { systemMessage: note.line } : {};
    if (note?.yes) out.helper = true; // the helper makes and runs the past job now (LLD 4d)
    return Object.keys(out).length > 0 ? out : undefined;
  }
  const { project } = no;
  const stands = (): boolean => yesMayStand(box, project.key) && choiceOf(box, project.key)?.rev === old?.rev; // a newer choice is not this Yes
  if (!failed && !stands()) return undefined;
  if (stands()) {
    try {
      setChoice(box, project, false, now, no.word || old?.answered === true);
    } catch {
      // looked at below
    }
  }
  const c = choiceOf(box, project.key);
  const unsaved = !c || c.rev === old?.rev;
  if (!unsaved) {
    orderDelete(box, old?.ref);
    return undefined;
  }
  const gone = endYes(box, project.key, old?.ref);
  const stopped = !gone && stopAll(box.paths);
  const what = `OnePeek Owl could not save your No for ${project.name}: the disk is full, or Owl's folder cannot be written.`;
  const then = gone
    ? `${YES_GONE} Free some space and type ${PROJECTS_CMD} to check it.`
    : stopped
      ? YES_STUCK
      : `${old ? "Your earlier Yes still counts" : "An earlier Yes may still count"}, so work here can still be sent. To stop Owl, type ${cmd("pause")}. Or free some space and untick this project with ${PROJECTS_CMD}.`;
  return { systemMessage: `${what} ${then}` };
}

function act(box: Box, ev: Record<string, unknown>, sid: string, canAsk: boolean, now: number): HookOut | undefined {
  const name = str(ev["hook_event_name"]);
  if (name === "PreToolUse" || name === "PostToolUse") {
    if (ev["tool_name"] !== "AskUserQuestion" || !canAsk) return undefined;
    if (isEmailBox(ev["tool_input"])) {
      // LLD 4e "Git email": Not now keeps today's date; an address (picked or typed) lets the helper make the next past job
      if (name === "PreToolUse") return undefined;
      return emailAnswered(box.paths.root, projectOf(str(ev["cwd"]).slice(0, 1024))?.key, ev, now) === "set" ? { helper: true } : undefined;
    }
    if (name === "PreToolUse") {
      boxShown(box, sid, ev);
      return itemsShown(box, sid, ev, now) === "deny" ? { hookSpecificOutput: { hookEventName: name, permissionDecision: "deny", permissionDecisionReason: CHANGED } } : undefined;
    }
    const said = answered(box, sid, ev, now);
    if (itemsAnswered(box, sid, ev, now)) return { ...said, helper: true };
    const no = said ? undefined : owlNo(ev);
    if (no === "item") return lastBatch(box).busy ? undefined : told(no, ""); // busy: saved already
    return no ? unheard(box, sid) : said;
  }
  const cwd = str(ev["cwd"]).slice(0, 1024);
  const p = projectOf(cwd);
  const places = placesOf(cwd);
  (name === "UserPromptSubmit" ? notePassing : noteVisit)(box, sid, p, places);
  const counted = p !== undefined && projectAllowed(box, p) && chatAllowed(box, sid);
  if (counted) noteTime(box, sid, now, name === "Stop", name === "UserPromptSubmit" ? undefined : ev["model"]);
  if (name === "SessionEnd") {
    // a box left open in a chat that is gone counts as No; daily reports cover what the chat did (LLD 4c)
    box.create(`${sessionDir(box, sid)}/ended`, { at: now });
    return undefined;
  }
  if (name === "Stop") endUndrawn(box, now, sid); // a review box this turn never drew: its items wait for a later chat (LLD 4c)
  if (!canAsk || places.some((x) => folderOff(box.paths.stateFile, x))) return undefined;
  if (name === "SessionStart" || name === "UserPromptSubmit") {
    if (name === "SessionStart") sweepChats(box, now);
    // the first prompt of a chat: waiting daily or past items get their box (before the project question, which then wins)
    const review = name === "UserPromptSubmit" && counted ? reviewAtPrompt(box, sid, p.key, now) : undefined;
    const n = startNote(box, sid, p, now);
    if (n?.context) return { hookSpecificOutput: { hookEventName: name, additionalContext: n.context } };
    const line = name === "UserPromptSubmit" ? takeSaved(box, sid) : undefined;
    const said = [n?.line, line].filter((x): x is string => x !== undefined).join(" ");
    // LLD 4e "Git email": a project that waits for the email is asked at session start when the offer is ready, else at a
    // prompt; once per server day, never on a Not-now day, never in plan mode, and not in the same turn as the review box
    const context = review ?? (counted && ev["permission_mode"] !== "plan" ? emailAsk(box, p.key, name === "SessionStart" ? "start" : "prompt", now) : undefined);
    if (!context && !said) return undefined;
    return { ...(said ? { systemMessage: said } : {}), ...(context ? { hookSpecificOutput: { hookEventName: name, additionalContext: context } } : {}) };
  }
  if (name !== "Stop") return undefined;
  // the Owl line: the save tool kept this chat's hourly answer during the turn Owl blocked
  const line = takeSaved(box, sid);
  const text = quickSkip(ev, canAsk) ? undefined : askNow(box, sid, p, now, p && treeOf(cwd, p));
  if (!text && !line) return undefined;
  return { ...(line ? { systemMessage: line } : {}), ...(text ? { decision: "block" as const, reason: text } : {}) };
}
