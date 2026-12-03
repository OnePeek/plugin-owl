// `RecordV3` of contracts/openapi/ai-plugin.yaml as types plus a strict validator (allow-list: any unknown field fails).
// The validator mirrors the server's field codes so a record that would be rejected is never sent (AIP-E3).
import { isToolId } from "../adapters/types.js";
import { CAPS, COMMIT_PATTERN, SKILL_PATTERN } from "../insight/form.js";
import { TOPICS } from "../insight/types.js";
/** `daily` and `past` stay valid for stored records; this build sends neither (decision 624). */
const INSIGHT_SOURCES = ["hourly", "session_start", "session_end", "daily", "past"];
const WITHHELD_SOURCES = ["review", "filter"];
const HEX64 = /^[0-9a-f]{64}$/;
const TS = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$/;
const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MODEL = /^[A-Za-z0-9._:-]{1,64}$/;
const HEAD = ["schema", "kind", "env", "audience", "install_id", "seq", "prev_hash", "created_at_device", "key_store", "plugin_version", "plugin_build_sha256", "rules_sha256", "tool", "tool_version"];
const CONTENT = ["source", "period", "session_ref", "project_ref", "included", "items", "skills", "facts", "commit_ids", "consent_version", "count"];
/** What each kind must have, and what it may have. */
const FIELDS = {
    insights: { must: ["source", "period", "project_ref", "items", "consent_version"], may: ["session_ref", "skills", "facts", "commit_ids"] },
    project_choice: { must: ["project_ref", "included", "consent_version"], may: [] },
    withheld: { must: ["source", "project_ref", "count", "consent_version"], may: [] },
    held: { must: ["reason_code"], may: [] },
    expired: { must: ["reason_code"], may: [] },
};
export function validateRecord(r) {
    const errs = [];
    const bad = (path, code) => void errs.push({ path, code });
    const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
    const int = (v, path, min, max) => {
        if (typeof v !== "number" || !Number.isInteger(v))
            bad(path, "type");
        else if (v < min || v > max)
            bad(path, "range");
    };
    const str = (v, path, re, max) => {
        if (typeof v !== "string")
            bad(path, "type");
        else if ([...v].length > max)
            bad(path, "too_long");
        else if (!re.test(v) || v !== v.normalize("NFC"))
            bad(path, "pattern");
    };
    const exact = (o, must, base, may = []) => {
        for (const k of Object.keys(o))
            if (!must.includes(k) && !may.includes(k))
                bad(`${base}${k}`, "unknown_field");
        for (const k of must)
            if (o[k] === undefined)
                bad(`${base}${k}`, "required");
    };
    const list = (v, path, min, max, each) => {
        if (!Array.isArray(v))
            return bad(path, "type");
        if (v.length < min)
            bad(path, "range");
        if (v.length > max)
            bad(path, "too_many");
        v.forEach((x, i) => each(x, `${path}.${i}`));
    };
    if (!isObj(r))
        return [{ path: "", code: "type" }];
    exact(r, HEAD, "", [...CONTENT, "reason_code"]);
    if (r["schema"] !== "worklog_record.v3")
        bad("schema", "enum");
    if (!["local", "preprod", "prod"].includes(r["env"]))
        bad("env", "enum");
    if (r["audience"] !== "onepeek-ai-plugin")
        bad("audience", "enum");
    str(r["install_id"], "install_id", UUID, 36);
    int(r["seq"], "seq", 1, Number.MAX_SAFE_INTEGER);
    str(r["prev_hash"], "prev_hash", HEX64, 64);
    str(r["created_at_device"], "created_at_device", TS, 30);
    if (r["key_store"] !== "hardware" && r["key_store"] !== "software")
        bad("key_store", "enum");
    str(r["plugin_version"], "plugin_version", /^.+$/, 32);
    str(r["plugin_build_sha256"], "plugin_build_sha256", HEX64, 64);
    str(r["rules_sha256"], "rules_sha256", HEX64, 64);
    if (!isToolId(r["tool"]))
        bad("tool", "enum");
    str(r["tool_version"], "tool_version", /^.+$/, 32);
    const kind = r["kind"];
    if (typeof kind !== "string" || !Object.hasOwn(FIELDS, kind)) {
        bad("kind", "enum");
        return errs;
    }
    const { must, may } = FIELDS[kind];
    for (const k of must)
        if (r[k] === undefined)
            bad(k, "required");
    for (const k of [...CONTENT, "reason_code"])
        if (r[k] !== undefined && !must.includes(k) && !may.includes(k))
            bad(k, "forbidden_field");
    if (r["source"] === "past" && r["facts"] !== undefined)
        bad("facts", "forbidden_field");
    const has = (k) => r[k] !== undefined;
    if (has("reason_code"))
        str(r["reason_code"], "reason_code", /^[a-z][a-z_]{0,39}$/, 40);
    if (has("project_ref"))
        str(r["project_ref"], "project_ref", UUID, 36);
    if (has("session_ref"))
        str(r["session_ref"], "session_ref", UUID, 36);
    if (has("consent_version"))
        str(r["consent_version"], "consent_version", /^/, 32);
    if (has("included") && typeof r["included"] !== "boolean")
        bad("included", "type");
    if (has("source") && !(kind === "withheld" ? WITHHELD_SOURCES : INSIGHT_SOURCES).includes(r["source"]))
        bad("source", "enum");
    if (has("count"))
        int(r["count"], "count", 1, CAPS.items);
    const p = r["period"];
    if (p !== undefined) {
        if (!isObj(p))
            bad("period", "type");
        else {
            exact(p, ["start", "end"], "period.");
            str(p["start"], "period.start", DATE, 10);
            str(p["end"], "period.end", DATE, 10);
        }
    }
    if (has("items")) {
        const topics = [];
        list(r["items"], "items", 1, CAPS.items, (x, path) => {
            if (!isObj(x))
                return bad(path, "type");
            exact(x, ["topic", "text", "asked"], `${path}.`);
            topics.push(x["topic"]);
            if (!TOPICS.includes(x["topic"]))
                bad(`${path}.topic`, "enum");
            if (x["text"] === "")
                bad(`${path}.text`, "range");
            str(x["text"], `${path}.text`, /^/, CAPS.chars);
            if (typeof x["asked"] !== "boolean")
                bad(`${path}.asked`, "type");
        });
        const highlights = topics.filter((t) => t === "highlight").length;
        if (highlights > CAPS.highlights || topics.length - highlights > CAPS.others)
            bad("items", "too_many");
    }
    if (has("skills"))
        list(r["skills"], "skills", 0, CAPS.skills, (x, path) => str(x, path, new RegExp(SKILL_PATTERN), 40));
    if (has("commit_ids")) {
        list(r["commit_ids"], "commit_ids", 1, CAPS.commits, (x, path) => str(x, path, new RegExp(COMMIT_PATTERN), 64));
        const ids = r["commit_ids"];
        if (Array.isArray(ids) && new Set(ids).size !== ids.length)
            bad("commit_ids", "pattern");
    }
    const f = r["facts"];
    if (f !== undefined) {
        if (!isObj(f))
            bad("facts", "type");
        else {
            exact(f, ["started_at_device", "ended_at_device", "turn_count"], "facts.", ["model_id"]);
            str(f["started_at_device"], "facts.started_at_device", TS, 30);
            str(f["ended_at_device"], "facts.ended_at_device", TS, 30);
            int(f["turn_count"], "facts.turn_count", 0, 100000);
            if (f["model_id"] !== undefined)
                str(f["model_id"], "facts.model_id", MODEL, 64);
        }
    }
    return errs;
}
