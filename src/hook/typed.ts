// Only the person starts connect, reset, disconnect and projects (LLD 4d; Vanguard record 926). Claude Code fires
// `UserPromptExpansion` when the person types a command, never when Claude calls a tool: the hook writes a one-use ticket
// `typed/<verb>` holding `{at, session_id}` (user-only, atomic; no prompt text, no arguments). The CLI run inside Claude
// Code (`CLAUDECODE=1`) takes it by an atomic rename; without one under 120 s old it refuses (exit 3).
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { PLUGIN_NAME, PROJECTS_VERB, TYPED_VERBS, type TypedVerb } from "../words/commands.js";

export const TICKET_MS = 120_000;
/** Exit code of a CLI run Claude started without the person's command. */
export const NOT_TYPED_EXIT = 3;

export const typedDir = (root: string): string => join(root, "typed");

/** `onepeek-owl:<verb>` of a typed command, when it is one of the four. */
export function typedVerb(commandName: unknown): TypedVerb | undefined {
  if (typeof commandName !== "string" || !commandName.startsWith(`${PLUGIN_NAME}:`)) return undefined;
  const verb = commandName.slice(PLUGIN_NAME.length + 1);
  return (TYPED_VERBS as readonly string[]).includes(verb) ? (verb as TypedVerb) : undefined;
}

/** Writes the ticket atomically (a temp file, then a rename). Never throws. */
export function writeTicket(root: string, verb: TypedVerb, sessionId: string, now = Date.now()): boolean {
  try {
    const dir = typedDir(root);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `${verb}.${randomBytes(6).toString("hex")}.tmp`);
    writeFileSync(tmp, JSON.stringify({ at: now, session_id: sessionId.slice(0, 200) }), { mode: 0o600 });
    renameSync(tmp, join(dir, verb));
    return true;
  } catch {
    return false;
  }
}

/** The hook side: a `UserPromptExpansion` event of one of the four commands writes its ticket. Prints nothing. */
export function onExpansion(ev: Record<string, unknown>, root: string, now = Date.now()): void {
  const verb = typedVerb(ev["command_name"]);
  if (!verb) return;
  writeTicket(root, verb, typeof ev["session_id"] === "string" ? ev["session_id"] : "", now);
}

/** The CLI side: takes the ticket of this verb once (atomic rename). True only for a ticket under 120 s old. */
export function takeTicket(root: string, verb: TypedVerb, now = Date.now()): boolean {
  const file = join(typedDir(root), verb);
  const mine = `${file}.${randomBytes(6).toString("hex")}.taken`;
  try {
    renameSync(file, mine);
  } catch {
    return false;
  }
  try {
    const t = JSON.parse(readFileSync(mine, "utf8")) as { at?: unknown };
    return typeof t.at === "number" && t.at <= now + 5_000 && now - t.at < TICKET_MS;
  } catch {
    return false;
  } finally {
    rmSync(mine, { force: true });
  }
}

/** The CLI's verb for a command line: connect, reset (connect --reset), disconnect (uninstall), projects (choices). */
export function verbOf(cmd: string, reset: boolean): TypedVerb | undefined {
  if (cmd === "connect") return reset ? "reset" : "connect";
  if (cmd === "uninstall") return "disconnect";
  if (cmd === "choices") return PROJECTS_VERB;
  return undefined;
}

/** Inside Claude Code a ticket is needed; a run from the person's own terminal needs none. */
export function allowed(root: string, cmd: string, reset: boolean, insideClaude: boolean, now = Date.now()): { ok: true } | { ok: false; verb: TypedVerb } {
  const verb = verbOf(cmd, reset);
  if (!verb || !insideClaude) return { ok: true };
  return takeTicket(root, verb, now) ? { ok: true } : { ok: false, verb };
}
