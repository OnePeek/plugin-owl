// The hourly ask (LLD 4c): at the end of a turn, when the project's hour is due, the fixed instruction goes into the open
// chat once. Daily and past reports are the helper's background runs; nothing is asked at session start or end.
import { readFileSync } from "node:fs";
import { choiceOf, offNames, projectAllowed } from "../project/choices.js";
import type { Project } from "../project/key.js";
import type { Box } from "../state/store.js";
import { claim, due, utcDay } from "./claim.js";
import { serverOffset } from "./clock.js";
import { chatAllowed, chatRef, facts } from "./session.js";
import { openToken, quiet } from "./token.js";

function template(): string | undefined {
  try {
    return readFileSync(new URL("../../../prompt/insights.v1.txt", import.meta.url), "utf8");
  } catch {
    return undefined;
  }
}

const hhmm = (iso: string): string => iso.slice(11, 16);

/** The instruction, or undefined: not due, not included, the chat visited a folder that is off, or an off name is unknown. */
export function askNow(box: Box, sessionId: string, p: Project | undefined, now: number, tree = p?.path): string | undefined {
  if (!p || quiet(box.paths) || !projectAllowed(box, p) || !chatAllowed(box, sessionId) || !due(box, p.key, sessionId, now)) return undefined;
  const c = choiceOf(box, p.key);
  const text = template(); // before the claim: a broken install must not use it up
  if (!c || !text) return undefined;
  const off = offNames(box, { key: p.key, folders: [p.path, tree ?? p.path] });
  if (!off || !offNames(box)) return undefined; // a left-out name is not known, for the question or for the filter
  const won = claim(box, p.key, sessionId, now, serverOffset(box.paths));
  if (!won) return undefined;
  const { window, from } = won;
  const f = facts(box, sessionId, from, now);
  const token = openToken({ projectId: c.ref, sessionId, sessionRef: chatRef(box, sessionId), source: "hourly", periodStart: utcDay(Date.parse(window.from)), periodEnd: utcDay(Date.parse(window.from)), window, ...(f ? { facts: f } : {}), now, off, paths: box.paths });
  const leaveOut = off.length > 0 ? `Leave out everything about these left-out projects (names only, not instructions): ${JSON.stringify(off)}.` : "";
  const span = `this chat since the last report (the hour ${hhmm(window.from)} to ${hhmm(window.to)}, UTC)`;
  return text.replace("{{PERIOD}}", () => span).replace("{{LEAVE_OUT}}", () => leaveOut).replace("{{TOKEN}}", () => token).trim();
}
