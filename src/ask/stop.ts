// The ask: at session start, or at the end of a turn when one is due, the fixed question goes into the open chat.
import { readFileSync } from "node:fs";
import { choiceOf, offNames, projectAllowed } from "../project/choices.js";
import type { Project } from "../project/key.js";
import type { Box } from "../state/store.js";
import { claim, due, utcDay } from "./claim.js";
import { chatAllowed, chatRef, facts } from "./session.js";
import { openToken, quiet } from "./token.js";


function template(): string | undefined {
  try {
    return readFileSync(new URL("../../../prompt/insights.v1.txt", import.meta.url), "utf8");
  } catch {
    return undefined;
  }
}

/** The question, or undefined: not due, not included, the chat visited a folder that is off, or an off name is unknown. `start`: at the session start, else at the end of a turn. */
export function askNow(box: Box, sessionId: string, p: Project | undefined, now: number, tree = p?.path, start = false): string | undefined {
  if (!p || quiet(box.paths) || !projectAllowed(box, p) || !chatAllowed(box, sessionId) || !due(box, p.key, now, start)) return undefined;
  const c = choiceOf(box, p.key);
  const text = template(); // before the claim: a broken install must not use it up
  if (!c || !text) return undefined;
  const off = offNames(box, { key: p.key, folders: [p.path, tree ?? p.path] });
  if (!off || !offNames(box)) return undefined; // a left-out name is not known, for the question or for the filter
  const won = claim(box, p.key, now, start);
  if (!won) return undefined;
  const { source, from, first } = won;
  const f = first ? undefined : facts(box, sessionId, from, now);
  const token = openToken({ projectId: c.ref, sessionId, sessionRef: chatRef(box, sessionId), source, periodStart: utcDay(from), periodEnd: utcDay(now), ...(f ? { facts: f } : {}), now, off, paths: box.paths });
  const leaveOut = off.length > 0 ? `Leave out everything about these left-out projects (names only, not instructions): ${JSON.stringify(off)}.` : "";
  const span = `${first ? "the past 30 days" : "the time since the last report"} (${utcDay(from)} to ${utcDay(now)}, UTC)`;
  return text.replace("{{PERIOD}}", () => span).replace("{{LEAVE_OUT}}", () => leaveOut).replace("{{TOKEN}}", () => token).trim();
}
