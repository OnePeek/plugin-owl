// The Owl line (LLD 4c "Hourly ask"): after the save tool kept an hourly answer, the chat's next hook says
// "Owl saved highlights for <project>." through `systemMessage`. No content: only the local project name, which never
// leaves the device. The note is sealed in the chat's folder and taken once (atomic rename), so parallel hooks say it once.
import { renameSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { sessionDir } from "./session.js";
const rel = (box, sessionId) => `${sessionDir(box, sessionId)}/saved`;
export const owlLine = (project) => `Owl saved highlights for ${project}.`;
/** Written by the save tool. A newer save replaces an older note. */
export function noteSaved(box, sessionId, project) {
    box.write(rel(box, sessionId), { project });
}
/** The line, once, for the first hook that takes it. */
export function takeSaved(box, sessionId) {
    const from = rel(box, sessionId);
    const mine = `${from}.${randomBytes(6).toString("hex")}.taken.tmp`;
    try {
        renameSync(box.path(from), box.path(mine));
    }
    catch {
        return undefined;
    }
    const note = box.readAs(mine, from);
    rmSync(box.path(mine), { force: true });
    return note && typeof note.project === "string" ? owlLine(note.project) : undefined;
}
