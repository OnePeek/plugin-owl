// The fixed form of the save tool (AIP-B7). Claude's answer is untrusted: unknown fields, wrong types and anything over a cap
// refuse the whole form. Nothing is cut to fit. A problem is a fixed line and never holds any of the text.
import { TOPICS } from "./types.js";
/** AIP-E3 (provisional). */
export const CAPS = { items: 12, highlights: 5, others: 8, chars: 600, skills: 12, commits: 50, token: 256, names: 30, nameChars: 60 };
export const SKILL_PATTERN = "^[A-Za-z0-9][A-Za-z0-9 .+#/-]{0,39}$";
export const COMMIT_PATTERN = "^([0-9a-f]{40}|[0-9a-f]{64})$";
/** One sent character can arrive as several pieces. */
const MAX_RAW = 8 * CAPS.chars;
const SKILL = new RegExp(SKILL_PATTERN);
const COMMIT = new RegExp(COMMIT_PATTERN);
/** A plain object with every key of `must` and no key outside `must` and `may`. */
function fields(v, must, may = []) {
    if (typeof v !== "object" || v === null || Array.isArray(v))
        return null;
    const keys = Object.keys(v);
    return must.every((k) => keys.includes(k)) && keys.every((k) => must.includes(k) || may.includes(k)) ? v : null;
}
function readItem(v) {
    const o = fields(v, ["topic", "text", "ask_user"]);
    if (!o)
        return null;
    const { topic, text: raw, ask_user } = o;
    if (!TOPICS.includes(topic) || typeof raw !== "string" || typeof ask_user !== "boolean" || raw.length > MAX_RAW)
        return null;
    const text = raw.normalize("NFC"); // the form that is sent: counted, filtered and kept like this, and not changed after
    if (text.trim() === "" || [...text].length > CAPS.chars || /\p{Cs}/u.test(text))
        return null;
    return { topic: topic, text, ask_user };
}
function strings(v, max, re) {
    if (v === undefined)
        return [];
    return Array.isArray(v) && v.length <= max && v.every((s) => typeof s === "string" && re.test(s)) ? v : null;
}
/** The declared private names: at most 30 strings of 2 to 60 characters; undefined is none, null is a wrong list. */
export function readNames(v) {
    if (v === undefined)
        return [];
    if (!Array.isArray(v) || v.length > CAPS.names)
        return null;
    const out = v.map((s) => (typeof s === "string" ? s.normalize("NFC").trim() : ""));
    return out.every((s) => [...s].length >= 2 && [...s].length <= CAPS.nameChars) ? out : null;
}
export function readForm(args) {
    const no = (problem) => ({ ok: false, problem });
    const o = fields(args, ["token", "items"], ["skills", "commit_ids", "private_names"]);
    if (!o)
        return no("The form has exactly token, items, skills, commit_ids and private_names.");
    const { token } = o;
    if (typeof token !== "string" || token === "" || token.length > CAPS.token)
        return no("token is the one given in Owl's question.");
    if (!Array.isArray(o["items"]) || o["items"].length > CAPS.items)
        return no("items is a list of at most 12.");
    const items = o["items"].map(readItem);
    if (!items.every((i) => i !== null))
        return no("Each item has exactly topic (one of the five), text (1 to 600 characters) and ask_user (true or false).");
    const highlights = items.filter((i) => i.topic === "highlight").length;
    if (highlights > CAPS.highlights || items.length - highlights > CAPS.others)
        return no("At most 5 highlights, and at most 8 items of the other topics together.");
    const skills = strings(o["skills"], CAPS.skills, SKILL);
    if (!skills)
        return no("skills is a list of at most 12 public names of up to 40 plain characters.");
    const commit_ids = strings(o["commit_ids"], CAPS.commits, COMMIT);
    if (!commit_ids || new Set(commit_ids).size !== commit_ids.length)
        return no("commit_ids is a list of at most 50 different full commit ids.");
    const private_names = readNames(o["private_names"]);
    if (!private_names)
        return no("private_names is a list of at most 30 names of 2 to 60 characters.");
    return { ok: true, form: { token, items, skills: [...new Set(skills)], commit_ids, private_names } };
}
