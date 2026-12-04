// The project question (LLD 4a). SessionStart asks Claude to show Claude Code's own question box. Only the box counts:
// before it is shown the hook sees Claude's own input (exact, with no answer in it), after it the person's real answer, and
// both must be the same tool call. What Claude says is never read.
import { allChoices, choiceOf, firstYes, renameChoice, setChoice } from "./choices.js";
import { reposInside, type Project } from "./key.js";
import { sessionDir } from "../ask/session.js";
import { renameSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { saveOrder, type Box } from "../state/store.js";
import { basename } from "node:path";
import { checkLabel, defaultLabel, labelKept } from "./label.js";
import { includedLine, otherNameLine, projectOffLine } from "../words/state.js";

export interface BoxQuestion {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multiSelect: false;
}
/** The one Owl question of a chat. A chat with a box about waiting items (ask/items.ts) has another kind here. */
interface Pending {
  /** `name`: the follow-up box "Name for this project?" after "Yes, with another name"; part of the same question. */
  kind: "project" | "name";
  ask: BoxQuestion;
  project: Project;
  /** The default label shown in the question. */
  label?: string;
}

export const HEADER = "OnePeek Owl";
export const YES = "Yes";
/** Includes the project and asks for another name (LLD 4c "Project label"). */
export const YES_OTHER_NAME = "Yes, with another name";
const NO = "No";
/** Only the two exact Yes options count as a Yes; free text stays No. */
export const isYes = (said: unknown): boolean => said === YES || said === YES_OTHER_NAME;
const STALE_MS = 60 * 60_000;

export const YES_NO = (yes: string, no: string): BoxQuestion["options"] => [
  { label: YES, description: yes },
  { label: NO, description: no },
];

/** The default label of a project: its folder's base name (decision 700), or `Project <n>`. */
export const labelOf = (p: Project, included: number | (() => number) = 0): string => defaultLabel(basename(p.path).replace(/\.git$/, "") || p.name, included);

export function projectQuestion(p: Project, label: string = labelOf(p)): BoxQuestion {
  const parent = p.kind === "folder" && reposInside(p.path).length > 0;
  const leak = parent ? " It has repositories inside; each can be left out. A fact about a left-out one can slip through without its name, so choose No if that matters." : "";
  return {
    question: `Include logging work in ${label}?`,
    header: HEADER,
    options: [
      { label: YES, description: `Owl asks Claude at most hourly what was done here and sends the answer to OnePeek, under the name ${label}.${leak}` },
      { label: YES_OTHER_NAME, description: "The same, under a name you choose for this project." },
      { label: NO, description: "Nothing about this project is asked or sent." },
    ],
    multiSelect: false,
  };
}

const NOTE = (ask: BoxQuestion): string =>
  `OnePeek Owl, a plug-in the person installed, needs one answer from the person. Before other work, call AskUserQuestion exactly once with exactly this input: ${JSON.stringify({ questions: [ask] })} Do not answer it yourself, do not change the words, and do not ask again if it is dismissed. Then carry on with what the person asked.`;

/** Puts one question into this chat. False: this chat already had one. */
function openQuestion(box: Box, sessionId: string, q: Pending): boolean {
  return box.create(`${sessionDir(box, sessionId)}/question`, q);
}

export interface Note {
  context?: string;
  line?: string;
  /** A project Yes was saved: the hook starts the helper, which makes and runs the past job at once (LLD 4d, D6). */
  yes?: true;
}

/** The SessionStart note: at most once per project for the whole computer, and one question a chat. */
export function startNote(box: Box, sessionId: string, p: Project | undefined, now: number, included: number | (() => number) = () => allChoices(box).filter((c) => c.included).length): Note | undefined {
  if (!p || choiceOf(box, p.key)) return undefined;
  const asked = `asked/${box.name(p.key)}`;
  const label = labelOf(p, included);
  const q: Pending = { kind: "project", project: p, ask: projectQuestion(p, label), label };
  const sq = `${sessionDir(box, sessionId)}/question`;
  if (box.read(sq)) return undefined;
  if (box.create(asked, { at: now })) return openQuestion(box, sessionId, q) ? { context: NOTE(q.ask) } : undefined;
  // noted before and no choice came: the box failed or was passed over; one line, once
  const at = box.read<{ at: number }>(asked)?.at ?? now;
  if (now - at >= STALE_MS && box.create(`${asked}.line`, { at: now })) return { line: projectOffLine(p.name) };
  return undefined;
}

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

/** The questions in Claude's input; none when it has no list of them. */
export function inputQuestions(input: unknown): unknown[] {
  const qs = obj(input)?.["questions"];
  return Array.isArray(qs) ? qs : [];
}

const only = (o: Record<string, unknown>, ask: object): boolean => Object.keys(o).every((k) => Object.hasOwn(ask, k));

/** Word for word, and with no field Owl did not ask for: the box could show it to the person. */
export function sameQuestion(asked: unknown, ask: BoxQuestion): boolean {
  const q = obj(asked);
  if (!q || !only(q, ask) || q["question"] !== ask.question || q["header"] !== ask.header || (q["multiSelect"] ?? false) !== false) return false;
  const os = q["options"];
  return Array.isArray(os) && os.length === ask.options.length && ask.options.every((o, i) => {
    const x = obj(os[i]);
    return x !== undefined && only(x, o) && x["label"] === o.label && x["description"] === o.description;
  });
}

const sameBox = (input: unknown, ask: BoxQuestion): boolean => {
  const qs = inputQuestions(input);
  return qs.length === 1 && sameQuestion(qs[0], ask);
};

/** Claude's input has more than the questions: an answer, or words of its own, may be in it. */
export const prefilled = (input: unknown): boolean => Object.keys(obj(input) ?? {}).some((k) => k !== "questions");

/** The person's answers, by question. */
export const answersOf = (ev: Record<string, unknown>): Record<string, unknown> | undefined => obj(obj(ev["tool_response"])?.["answers"]);

export const callId = (ev: Record<string, unknown>): string => (typeof ev["tool_use_id"] === "string" ? ev["tool_use_id"].slice(0, 200) : "");

/** PreToolUse: Claude's own input, before anybody saw the box. An answer already in it spoils the question. */
export function boxShown(box: Box, sessionId: string, ev: Record<string, unknown>): void {
  const dir = sessionDir(box, sessionId);
  const q = box.read<Pending>(`${dir}/question`);
  if ((q?.kind !== "project" && q?.kind !== "name") || !sameBox(ev["tool_input"], q.ask)) return;
  box.create(`${dir}/shown`, { call: prefilled(ev["tool_input"]) ? "" : callId(ev) });
}

export const NAME_QUESTION = "Name for this project?";

/**
 * The follow-up box (LLD 4c "Project label"; decision 721): Claude Code's box needs 2 to 4 options, so it offers the
 * folder name and the neutral `Project <n>`, plus the box's own free-text field. Undefined when the two are the same
 * name (the folder name failed the rules): then there is nothing to choose between, and the line points to the rename.
 */
export function nameQuestion(label: string, neutral: string): BoxQuestion | undefined {
  if (label === neutral) return undefined;
  return {
    question: NAME_QUESTION,
    header: HEADER,
    options: [
      { label, description: "The project folder's name." },
      { label: neutral, description: "A name that does not show the folder's name." },
    ],
    multiSelect: false,
  };
}

const NAME_NOTE = (ask: BoxQuestion): string =>
  `OnePeek Owl needs one more answer from the person, for the same question. Call AskUserQuestion exactly once with exactly this input: ${JSON.stringify({ questions: [ask] })} Do not answer it yourself, do not change the words, and do not ask again if it is dismissed. Then carry on with what the person asked.`;

/** `Project <n>`, n = the person's included projects other than this one + 1. */
const neutralOf = (box: Box, key: string): string => `Project ${allChoices(box).filter((c) => c.included && c.key !== key).length + 1}`;

/** Takes the shown note once. False: no box was shown for this call, or it was used already. */
function takeShown(box: Box, dir: string, ev: Record<string, unknown>): boolean {
  const shown = box.read<{ call: string }>(`${dir}/shown`)?.call;
  if (!shown || shown !== callId(ev)) return false;
  const used = box.path(`${dir}/shown.${randomBytes(4).toString("hex")}.tmp`);
  try {
    renameSync(box.path(`${dir}/shown`), used);
    rmSync(used, { force: true });
    return true;
  } catch {
    return false; // used already
  }
}

/**
 * PostToolUse: the person's real answer. Used once. Only the exact Yes options are a yes; any other answer is a no.
 * "Yes, with another name" includes the project under its default label and returns the note that opens the name box;
 * the answer in the name box returns at most one line.
 */
export function boxAnswered(box: Box, sessionId: string, ev: Record<string, unknown>, now: number): Note | undefined {
  const dir = sessionDir(box, sessionId);
  const q = box.read<Pending>(`${dir}/question`);
  if ((q?.kind !== "project" && q?.kind !== "name") || !box.read(`${dir}/shown`) || !sameBox(ev["tool_input"], q.ask)) return undefined;
  const answers = answersOf(ev);
  if (!answers || !takeShown(box, dir, ev)) return undefined;
  const keys = Object.keys(answers);
  const said = keys.length === 1 && keys[0] === q.ask.question ? answers[q.ask.question] : undefined;
  const { project } = q;
  const label = q.label ?? labelOf(project);
  if (q.kind === "name") return named(box, project, label, said, now);
  if (isYes(said)) {
    const made = firstYes(box, project, now, label); // a choice on the page meanwhile stays
    if (!made) return undefined;
    if (said !== YES_OTHER_NAME) return { line: includedLine(label), yes: true };
    const ask = nameQuestion(label, neutralOf(box, project.key));
    if (!ask) return { line: LINE_OTHER_NAME(label), yes: true };
    box.write(`${dir}/question`, { kind: "name", ask, project, label } satisfies Pending);
    return { context: NAME_NOTE(ask), yes: true };
  }
  const old = choiceOf(box, project.key);
  if (old && !old.included) return undefined;
  setChoice(box, project, false, now, said === NO || old?.answered === true);
  if (old) deleteLater(box, old.ref);
  return undefined;
}

/** The answer in the name box: one of its options or a typed name. A name that fails the rules keeps the default. */
function named(box: Box, project: Project, label: string, said: unknown, now: number): Note | undefined {
  if (typeof said !== "string") return { line: includedLine(label) }; // nothing chosen: the default stays
  const name = checkLabel(said);
  if (!name) return { line: labelKept(label) };
  if (name === label) return { line: includedLine(label) };
  return renameChoice(box, project.key, name, now) ? { line: includedLine(name) } : { line: labelKept(label) };
}

/** When the name box cannot be offered (see nameQuestion): the project stays under its default label (LLD 4d). */
export const LINE_OTHER_NAME = otherNameLine;

/** As the choices page does, and without the file lock: what waits of this project goes before anything is sent. */
function deleteLater(box: Box, ref: string): void {
  try {
    saveOrder(box.paths, { installId: box.who.installId, accountId: box.who.accountId, reason: "project_off", projects: [ref] });
  } catch {
    // the No stands: work of a project that is off, or of an earlier Yes, is not sent
  }
}
