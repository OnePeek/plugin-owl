// The asking half of the hook. Any failure is silent, and a hook that overlaps a disconnect leaves nothing behind.
import { existsSync } from "node:fs";
import { itemQuestion, itemsAnswered, itemsShown } from "../ask/items.js";
import { askNow } from "../ask/stop.js";
import { chatAllowed, notePassing, noteTime, noteVisit, sessionDir, sweepChats } from "../ask/session.js";
import { quiet } from "../ask/token.js";
import { folderOff, projectAllowed } from "../project/choices.js";
import { placesOf, projectOf, treeOf } from "../project/key.js";
import { boxAnswered, boxShown, callId, HEADER, inputQuestions, startNote } from "../project/question.js";
import type { Paths } from "../paths.js";
import { envOff, flagOff } from "../state/off.js";
import { Box, dropOpen, endIfDisconnected, wipeAsk } from "../state/store.js";

export interface HookOut {
  systemMessage?: string;
  hookSpecificOutput?: { hookEventName: string; additionalContext?: string; permissionDecision?: "deny"; permissionDecisionReason?: string };
  /** Not printed: an answer about waiting items is there for the background helper. */
  helper?: true;
}

const CHANGED = "This is not the box OnePeek Owl offered. Call AskUserQuestion with exactly the input from the save_insight reply and no answers in it, or leave it. A box that was shown once is not shown again.";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export function onAsk(ev: Record<string, unknown>, paths: Paths, canAsk: boolean, now = Date.now()): HookOut | undefined {
  const box = Box.open(paths);
  const sid = str(ev["session_id"]);
  if (!box || !ID.test(sid) || envOff()) return undefined;
  try {
    if (quiet(paths)) return void passing(box, ev, sid);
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

/** The box about waiting items in a chat that had one, in another call than the one that counts: its answer would be ignored. */
function shownBefore(box: Box, sid: string, ev: Record<string, unknown>): boolean {
  const start = itemQuestion("").question.slice(0, -1);
  const item = inputQuestions(ev["tool_input"]).some((q) => {
    const { header, question } = (q ?? {}) as Record<string, unknown>;
    return header === HEADER && str(question).startsWith(start);
  });
  if (!item || box.read<{ kind?: string }>(`${sessionDir(box, sid)}/question`)?.kind !== "items") return false;
  return !box.list("items").some((n) => n.startsWith("shown.") && box.read<{ call: string }>(`items/${n}`)?.call === callId(ev));
}

function act(box: Box, ev: Record<string, unknown>, sid: string, canAsk: boolean, now: number): HookOut | undefined {
  const name = str(ev["hook_event_name"]);
  if (name === "PreToolUse" || name === "PostToolUse") {
    if (ev["tool_name"] !== "AskUserQuestion" || !canAsk) return undefined;
    if (name === "PreToolUse") {
      boxShown(box, sid, ev);
      return itemsShown(box, sid, ev, now) === "deny" || shownBefore(box, sid, ev) ? { hookSpecificOutput: { hookEventName: name, permissionDecision: "deny", permissionDecisionReason: CHANGED } } : undefined;
    }
    boxAnswered(box, sid, ev, now);
    return itemsAnswered(box, sid, ev, now) ? { helper: true } : undefined;
  }
  const cwd = str(ev["cwd"]).slice(0, 1024);
  const p = projectOf(cwd);
  const places = placesOf(cwd);
  (name === "UserPromptSubmit" ? notePassing : noteVisit)(box, sid, p, places);
  if (p && projectAllowed(box, p) && chatAllowed(box, sid)) noteTime(box, sid, now, name === "Stop", name === "UserPromptSubmit" ? undefined : ev["model"]);
  if (!canAsk || places.some((x) => folderOff(box.paths.stateFile, x))) return undefined;
  if (name === "SessionStart") {
    sweepChats(box, now);
    const n = startNote(box, sid, p, now);
    if (n?.context) return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: n.context } };
    return n?.line ? { systemMessage: n.line } : undefined;
  }
  if (name !== "Stop" || ev["stop_hook_active"] !== false) return undefined; // unclear counts as active: never a loop
  const text = askNow(box, sid, p, now, p && treeOf(cwd, p));
  return text ? { hookSpecificOutput: { hookEventName: "Stop", additionalContext: text } } : undefined;
}
