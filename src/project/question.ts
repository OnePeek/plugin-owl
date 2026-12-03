// The project question (LLD 4a). SessionStart asks Claude to show Claude Code's own question box. Only the box counts:
// before it is shown the hook sees Claude's own input (exact, with no answer in it), after it the person's real answer, and
// both must be the same tool call. What Claude says is never read.
import { choiceOf, firstYes, setChoice } from "./choices.js";
import { reposInside, type Project } from "./key.js";
import { sessionDir } from "../ask/session.js";
import { renameSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { saveOrder, type Box } from "../state/store.js";

export interface BoxQuestion {
  question: string;
  header: string;
  options: { label: string; description: string }[];
  multiSelect: false;
}
/** The one Owl question of a chat. A chat with a box about waiting items (ask/items.ts) has another kind here. */
interface Pending {
  kind: "project";
  ask: BoxQuestion;
  project: Project;
}

export const HEADER = "OnePeek Owl";
export const YES = "Yes";
const NO = "No";
const STALE_MS = 60 * 60_000;

export const YES_NO = (yes: string, no: string): BoxQuestion["options"] => [
  { label: YES, description: yes },
  { label: NO, description: no },
];

export function projectQuestion(p: Project): BoxQuestion {
  const parent = p.kind === "folder" && reposInside(p.path).length > 0;
  const leak = parent ? " It has repositories inside; each can be left out. A fact about a left-out one can slip through without its name, so choose No if that matters." : "";
  return {
    question: `Include logging work in ${p.name}?`,
    header: HEADER,
    options: YES_NO(`Owl asks Claude at most hourly what was done here and sends the answer to OnePeek.${leak}`, "Nothing about this project is asked or sent."),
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
}

/** The SessionStart note: at most once per project for the whole computer, and one question a chat. */
export function startNote(box: Box, sessionId: string, p: Project | undefined, now: number): Note | undefined {
  if (!p || choiceOf(box, p.key)) return undefined;
  const asked = `asked/${box.name(p.key)}`;
  const q: Pending = { kind: "project", project: p, ask: projectQuestion(p) };
  const sq = `${sessionDir(box, sessionId)}/question`;
  if (box.read(sq)) return undefined;
  if (box.create(asked, { at: now })) return openQuestion(box, sessionId, q) ? { context: NOTE(q.ask) } : undefined;
  // noted before and no choice came: the box failed or was passed over; one line, once
  const at = box.read<{ at: number }>(asked)?.at ?? now;
  if (now - at >= STALE_MS && box.create(`${asked}.line`, { at: now })) return { line: `OnePeek Owl: logging work in ${p.name} is off. To choose on a page on this computer, run /onepeek-projects.` };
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
  if (q?.kind !== "project" || !sameBox(ev["tool_input"], q.ask)) return;
  box.create(`${dir}/shown`, { call: prefilled(ev["tool_input"]) ? "" : callId(ev) });
}

/** PostToolUse: the person's real answer. Used once. Only the exact word Yes is a yes; any other answer is a no. */
export function boxAnswered(box: Box, sessionId: string, ev: Record<string, unknown>, now: number): void {
  const dir = sessionDir(box, sessionId);
  const q = box.read<Pending>(`${dir}/question`);
  const shown = box.read<{ call: string }>(`${dir}/shown`)?.call;
  if (q?.kind !== "project" || !shown || shown !== callId(ev) || !sameBox(ev["tool_input"], q.ask)) return;
  const answers = answersOf(ev);
  if (!answers) return;
  const used = box.path(`${dir}/shown.${randomBytes(4).toString("hex")}.tmp`);
  try {
    renameSync(box.path(`${dir}/shown`), used);
    rmSync(used, { force: true });
  } catch {
    return; // used already
  }
  const keys = Object.keys(answers);
  const said = keys.length === 1 && keys[0] === q.ask.question ? answers[q.ask.question] : undefined;
  const { project } = q;
  if (said === YES) return void firstYes(box, project, now); // a choice on the page meanwhile stays
  const old = choiceOf(box, project.key);
  if (old && !old.included) return;
  setChoice(box, project, false, now, said === NO || old?.answered === true);
  if (old) deleteLater(box, old.ref);
}

/** As the choices page does, and without the file lock: what waits of this project goes before anything is sent. */
function deleteLater(box: Box, ref: string): void {
  try {
    saveOrder(box.paths, { installId: box.who.installId, accountId: box.who.accountId, reason: "project_off", projects: [ref] });
  } catch {
    // the No stands: work of a project that is off, or of an earlier Yes, is not sent
  }
}
