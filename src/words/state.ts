// The state sentences and the lines the person sees in Claude (LLD 4d "Lines the person sees in Claude" and "State
// sentences"): one module, used by `/onepeek-owl:status`, `owl_status` and the hooks. Each names a command the person can
// type; none names a flag.
import { cmd, UNINSTALL_PLUGIN, type TypedVerb } from "./commands.js";

export const NOT_CONNECTED = `Not connected to OnePeek. To connect, type ${cmd("connect")}.`;
export const ALREADY_CONNECTED = `This computer is already connected. To replace its connection (lost key or a fresh start), type ${cmd("reset")}.`;
export const REVOKED = `This device was revoked on OnePeek. Nothing is sent. To connect it again, type ${cmd("reset")}.`;
export const KEY_EXPIRED = `This device's key expired. Nothing is sent. To connect again, type ${cmd("reset")}.`;
export const SIGN_IN_ENDED = `Your OnePeek sign-in on this device ended. Nothing is sent. To sign in again, type ${cmd("reset")}.`;
export const NEEDS_RESET = `OnePeek and this device disagree about what was sent, so Owl stopped sending. To start fresh on this device, type ${cmd("reset")}. Work already on OnePeek stays there.`;
export const FORMAT_REFUSED = `OnePeek refused Owl's record format (schema_invalid). Owl tries again every hour. If this stays, update Owl or type ${cmd("reset")}.`;
export const RESET_LIMIT = `This account has reset its devices too often for now. Try again later, or disconnect this device on the OnePeek Owl page and type ${cmd("connect")}.`;
export const PAUSED_EVERYWHERE = `Owl is paused everywhere, so nothing is asked or sent. To start it, type ${cmd("resume")}.`;
export const PAUSED_HERE = `Owl is paused in this project. To start it here, type ${cmd("resume", { here: true })}.`;
/** Damaged modes: pauses of single folders were lost with the damaged file. */
export const STILL_STOPPED = `Owl's saved modes were damaged, so it no longer knows which folders you paused or turned off in one project. Every folder stays paused until you type ${cmd("resume", { here: true })} in it.`;
export const UNFINISHED = `The last disconnect did not finish. Type ${cmd("disconnect")} to finish it, or ${cmd("connect")} to connect.`;
export const DISCONNECTED = `Disconnected: this device's sign-in was revoked and Owl's data and keys on this computer were deleted. To remove the plug-in, type ${UNINSTALL_PLUGIN}.`;
/** The CLI run by Claude without the person's typed command (exit 3). */
export const notTyped = (verb: TypedVerb): string => `Only the person can start this. Ask them to type ${cmd(verb)}.`;

/** The device's own blocks, by the `blocked` value in controls. */
export const BLOCKED: Record<string, string> = { revoked: REVOKED, disconnected: REVOKED, expired: KEY_EXPIRED, reconnect: SIGN_IN_ENDED, needs_reset: NEEDS_RESET };

/** The sentence for what stops sending now, or undefined. `schema_invalid` without a block is the 1 h wait (record 929). */
export function blockedSentence(c: { blocked?: string; last_error?: string; next_attempt_at?: number }, now: number): string | undefined {
  if (c.blocked) return BLOCKED[c.blocked];
  if (c.last_error === "schema_invalid" && (c.next_attempt_at ?? 0) > now) return FORMAT_REFUSED;
  return undefined;
}

// ---- lines shown once in Claude (hook `systemMessage`) ----

export const OPENING = `OnePeek Owl is opening your browser so you can connect this computer. If no page opens, or to do it later, type ${cmd("connect")}.`;

/** How the connect's fixed reasons read in the line (the others read as they are). */
const WHY_SHOWN: Record<string, string> = {
  "sign-in timed out": "the sign-in page timed out",
  "already connected on 3 computers": "this account is already connected on 3 computers; disconnect one on the OnePeek Owl page first",
};
export const shownWhy = (why: string): string => WHY_SHOWN[why] ?? why;
export const notConnectedLine = (why: string): string => `OnePeek Owl is not connected: ${shownWhy(why)}. To connect, type ${cmd("connect")}.`;

/** After Connect (the command prints the same line). `insights`: the person's consent on the Connect page. */
export function connectedLine(email: string | undefined, insights: boolean): string {
  const who = email ? `OnePeek Owl is connected to ${email}.` : "OnePeek Owl is connected.";
  return insights
    ? `${who} Next: in each project Owl asks once whether to include it. For an included project it reads your last 30 days of commits right away, then notes your work about once an hour while you use Claude there, and once a day.`
    : `${who} Insights are off, so Owl sends no notes about your work. You can turn them on in OnePeek, on the Owl page.`;
}

export const includedLine = (label: string): string => `OnePeek Owl: ${label} is included. Owl is reading your last 30 days of commits here now; the first hourly note comes after about an hour of work in this project.`;
/** A daily or past job of this project waits for a git user.email (LLD 4d; Captain's S3 ruling: no word "past"). */
/** `owl_status`, a project the person did not include. */
export const NOT_INCLUDED = `not included. To include it, the person types ${cmd("projects")}`;
export const NO_EMAIL_WAITING = "Owl is waiting: this project has no git email";
export const noEmailLine = (): string => `OnePeek ${NO_EMAIL_WAITING}. Set git's user.email here to the address on your commits (git config user.email <address>); Owl goes on as soon as it is set.`;
export const projectOffLine = (name: string): string => `OnePeek Owl: logging work in ${name} is off. To choose on a page on this computer, type ${cmd("projects")}.`;
export const otherNameLine = (label: string): string => `OnePeek Owl: this project is included as ${label}. To give it another name, type ${cmd("projects")}.`;
export const labelKeptLine = (label: string): string => `OnePeek Owl: that name cannot be used, so this project is called ${label}. To change it, type ${cmd("projects")}.`;
