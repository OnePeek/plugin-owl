// Reads the background run's `--output-format json` answer and sorts every ending into what the job does next
// (LLD section 4c): items, a run failure (retried, F5), a known stop (F9: no new run that day) or a flag error (gave_up update_needed).
import { CAPS, readNames, SKILL_PATTERN } from "../insight/form.js";
import { TOPICS } from "../insight/types.js";
const FLAG_ERROR = /unknown option|unrecognized option|invalid option|error: option '/i;
const SIGNED_OUT = /not logged in|please run \/login|invalid api key|authentication_error|oauth token (has )?expired|login required/i;
const USAGE = /usage limit|limit reached|rate_limit|out of (extra )?usage|credit balance is too low/i;
const SKILL = new RegExp(SKILL_PATTERN);
function known(text) {
    if (FLAG_ERROR.test(text))
        return { kind: "update_needed" };
    if (SIGNED_OUT.test(text))
        return { kind: "stop", problem: "claude_signed_out" };
    if (USAGE.test(text))
        return { kind: "stop", problem: "claude_usage_limit" };
    return undefined;
}
/** Items within the caps (at most 5 highlights and 8 others; extras are dropped, never cut), skills by pattern. */
export function readItems(v) {
    if (!v || typeof v !== "object" || Array.isArray(v))
        return undefined;
    const o = v;
    if (!Array.isArray(o.items))
        return undefined;
    const items = [];
    let highlights = 0;
    for (const x of o.items) {
        const i = x;
        if (!i || typeof i.text !== "string" || typeof i.ask_user !== "boolean" || !TOPICS.includes(i.topic))
            return undefined;
        const text = i.text.normalize("NFC");
        if (text.trim() === "" || [...text].length > CAPS.chars)
            continue;
        const hl = i.topic === "highlight";
        if (hl ? highlights >= CAPS.highlights : items.length - highlights >= CAPS.others)
            continue;
        if (hl)
            highlights++;
        items.push({ topic: i.topic, text, ask_user: i.ask_user });
    }
    const skills = Array.isArray(o.skills) ? [...new Set(o.skills.filter((s) => typeof s === "string" && SKILL.test(s)))].slice(0, CAPS.skills) : [];
    // a list Owl cannot read could hide a name: the answer is unparsed and the run is tried again
    const private_names = readNames(o.private_names);
    if (!private_names)
        return undefined;
    return { items, skills, author_unknown: o.author_unknown === true, private_names };
}
export function readAnswer(end) {
    if (end.kind === "timeout")
        return { kind: "retry", why: "timeout" };
    if (end.kind === "crash")
        return known(`${end.stderr}\n${end.stdout}`) ?? { kind: "retry", why: "crash" };
    let doc;
    try {
        doc = JSON.parse(end.stdout);
    }
    catch {
        return { kind: "retry", why: "unparsed" };
    }
    if (doc.is_error === true)
        return known(typeof doc.result === "string" ? doc.result : "") ?? { kind: "retry", why: "crash" };
    let body = doc.structured_output;
    if (body === undefined && typeof doc.result === "string") {
        try {
            body = JSON.parse(doc.result);
        }
        catch {
            return { kind: "retry", why: "unparsed" };
        }
    }
    const read = readItems(body);
    return read ? { kind: "items", ...read } : { kind: "retry", why: "unparsed" };
}
