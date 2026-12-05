// The background run's input (LLD section 4e): the fixed command alone, no data Owl gathered. The template (past.v1 or
// daily.v2) is filled with data blocks only: the window start (daily), the project's chat folder, the person's addresses
// (this Mac's default author address and the GitHub ones when known) and, for daily, Owl's own copy of the items already
// sent for the window. Never a commit, a file or a chat line.
import { hostname, userInfo } from "node:os";
const oneLine = (s) => s.replace(/[\r\n\t\x1f]+/g, " ").trim();
const list = (xs) => (xs.length ? xs.map((x) => `- ${oneLine(x)}`).join("\n") : "none");
/** This Mac's default git author addresses, `<username>@<hostname>` and `<username>@<hostname>.local` (LLD 4e). */
export function macAddresses(user = safe(() => userInfo().username), host = safe(hostname)) {
    const h = host.replace(/\.local$/i, "");
    return user && h ? [`${user}@${h}`, `${user}@${h}.local`] : [];
}
function safe(f) {
    try {
        return f();
    }
    catch {
        return "";
    }
}
/** The stdin of the run: the template with its data blocks filled in. */
export function buildInput(template, d) {
    return template
        .replaceAll("{{SINCE}}", d.window.from.slice(0, 10))
        .replaceAll("{{CHATS}}", oneLine(d.chats))
        .replaceAll("{{ADDRESSES}}", list([...new Set(d.addresses)]))
        .replaceAll("{{REPORTED}}", list(d.reported));
}
