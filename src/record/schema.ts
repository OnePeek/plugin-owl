// `RecordV3` and `RecordV4` of contracts/openapi/ai-plugin.yaml as types plus a strict validator (allow-list: any unknown field fails).
// The validator mirrors the server's field codes so a record that would be rejected is never sent (AIP-E3).
import { isToolId, type ToolId } from "../adapters/types.js";
import { CAPS, COMMIT_PATTERN, SKILL_PATTERN } from "../insight/form.js";
import { TOPICS, type Facts, type Item, type RecordSource } from "../insight/types.js";
import type { KeyStoreKind } from "../sign/keys.js";
import { GAVE_UP_REASONS, type GaveUpReason } from "../reasons.js";

interface Head {
  env: "local" | "preprod" | "prod";
  audience: "onepeek-ai-plugin";
  install_id: string;
  seq: number;
  prev_hash: string;
  created_at_device: string;
  key_store: KeyStoreKind;
  plugin_version: string;
  plugin_build_sha256: string;
  tool: ToolId;
  tool_version: string;
  /** Gap entries only: why the record at this seq was not sent. A code, never a value. */
  reason_code?: string;
}
export interface RecordV3 extends Head {
  schema: "worklog_record.v3";
  kind: "insights" | "project_choice" | "held" | "expired" | "withheld";
  rules_sha256: string;
  source?: RecordSource;
  period?: { start: string; end: string };
  session_ref?: string;
  project_ref?: string;
  included?: boolean;
  items?: Item[];
  skills?: string[];
  facts?: Facts;
  commit_ids?: string[];
  consent_version?: string;
  /** `withheld` only: how many items were held back on this computer. */
  count?: number;
}
/** `daily` and `past` stay valid for stored records; this build sends neither (decision 624). */
const INSIGHT_SOURCES = ["hourly", "session_start", "session_end", "daily", "past"];
const WITHHELD_SOURCES = ["review", "filter"];
/** A record an older build sent: kept with its receipt, never built or sent again. */
export interface RecordV2 extends Head {
  schema: "worklog_record.v2";
  kind: "session" | "discarded" | "held" | "expired";
  prompt_sha256: string;
  session_ref?: string;
  usage?: unknown;
  commits?: unknown;
  insight?: unknown;
}

export interface FieldCode {
  path: string;
  code: "required" | "type" | "too_long" | "too_many" | "pattern" | "enum" | "range" | "forbidden_field" | "unknown_field";
}

const HEX64 = /^[0-9a-f]{64}$/;
const TS = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$/;
const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MODEL = /^[A-Za-z0-9._:-]{1,64}$/;
const HEAD = ["schema", "kind", "env", "audience", "install_id", "seq", "prev_hash", "created_at_device", "key_store", "plugin_version", "plugin_build_sha256", "rules_sha256", "tool", "tool_version"];
const CONTENT = ["source", "period", "session_ref", "project_ref", "included", "items", "skills", "facts", "commit_ids", "consent_version", "count"];
/** What each kind must have, and what it may have. */
const FIELDS: Record<RecordV3["kind"], { must: string[]; may: string[] }> = {
  insights: { must: ["source", "period", "project_ref", "items", "consent_version"], may: ["session_ref", "skills", "facts", "commit_ids"] },
  project_choice: { must: ["project_ref", "included", "consent_version"], may: [] },
  withheld: { must: ["source", "project_ref", "count", "consent_version"], may: [] },
  held: { must: ["reason_code"], may: [] },
  expired: { must: ["reason_code"], may: [] },
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The field checks both schemas share; each pushes its field codes into `errs`. */
function checker(errs: FieldCode[]) {
  const bad = (path: string, code: FieldCode["code"]): void => void errs.push({ path, code });
  const int = (v: unknown, path: string, min: number, max: number): void => {
    if (typeof v !== "number" || !Number.isInteger(v)) bad(path, "type");
    else if (v < min || v > max) bad(path, "range");
  };
  const str = (v: unknown, path: string, re: RegExp, max: number): void => {
    if (typeof v !== "string") bad(path, "type");
    else if ([...v].length > max) bad(path, "too_long");
    else if (!re.test(v) || v !== v.normalize("NFC")) bad(path, "pattern");
  };
  const exact = (o: Record<string, unknown>, must: string[], base: string, may: string[] = []): void => {
    for (const k of Object.keys(o)) if (!must.includes(k) && !may.includes(k)) bad(`${base}${k}`, "unknown_field");
    for (const k of must) if (o[k] === undefined) bad(`${base}${k}`, "required");
  };
  const list = (v: unknown, path: string, min: number, max: number, each: (x: unknown, path: string) => void): void => {
    if (!Array.isArray(v)) return bad(path, "type");
    if (v.length < min) bad(path, "range");
    if (v.length > max) bad(path, "too_many");
    v.forEach((x, i) => each(x, `${path}.${i}`));
  };
  /** The signed head every record has. */
  const head = (r: Record<string, unknown>): void => {
    if (!["local", "preprod", "prod"].includes(r["env"] as string)) bad("env", "enum");
    if (r["audience"] !== "onepeek-ai-plugin") bad("audience", "enum");
    str(r["install_id"], "install_id", UUID, 36);
    int(r["seq"], "seq", 1, Number.MAX_SAFE_INTEGER);
    str(r["prev_hash"], "prev_hash", HEX64, 64);
    str(r["created_at_device"], "created_at_device", TS, 30);
    if (r["key_store"] !== "hardware" && r["key_store"] !== "software") bad("key_store", "enum");
    str(r["plugin_version"], "plugin_version", /^.+$/, 32);
    str(r["plugin_build_sha256"], "plugin_build_sha256", HEX64, 64);
    str(r["rules_sha256"], "rules_sha256", HEX64, 64);
    if (!isToolId(r["tool"])) bad("tool", "enum");
    str(r["tool_version"], "tool_version", /^.+$/, 32);
  };
  /** Items, skills, commit ids and facts: the same caps in both schemas. */
  const content = (r: Record<string, unknown>): void => {
    const has = (k: string): boolean => r[k] !== undefined;
    if (has("items")) {
      const topics: unknown[] = [];
      list(r["items"], "items", 1, CAPS.items, (x, path) => {
        if (!isObj(x)) return bad(path, "type");
        exact(x, ["topic", "text", "asked"], `${path}.`);
        topics.push(x["topic"]);
        if (!(TOPICS as readonly unknown[]).includes(x["topic"])) bad(`${path}.topic`, "enum");
        if (x["text"] === "") bad(`${path}.text`, "range");
        str(x["text"], `${path}.text`, /^/, CAPS.chars);
        if (typeof x["asked"] !== "boolean") bad(`${path}.asked`, "type");
      });
      const highlights = topics.filter((t) => t === "highlight").length;
      if (highlights > CAPS.highlights || topics.length - highlights > CAPS.others) bad("items", "too_many");
    }
    if (has("skills")) list(r["skills"], "skills", 0, CAPS.skills, (x, path) => str(x, path, new RegExp(SKILL_PATTERN), 40));
    if (has("commit_ids")) {
      list(r["commit_ids"], "commit_ids", 1, CAPS.commits, (x, path) => str(x, path, new RegExp(COMMIT_PATTERN), 64));
      const ids = r["commit_ids"];
      if (Array.isArray(ids) && new Set(ids).size !== ids.length) bad("commit_ids", "pattern");
    }
    const f = r["facts"];
    if (f !== undefined) {
      if (!isObj(f)) bad("facts", "type");
      else {
        exact(f, ["started_at_device", "ended_at_device", "turn_count"], "facts.", ["model_id"]);
        str(f["started_at_device"], "facts.started_at_device", TS, 30);
        str(f["ended_at_device"], "facts.ended_at_device", TS, 30);
        int(f["turn_count"], "facts.turn_count", 0, 100000);
        if (f["model_id"] !== undefined) str(f["model_id"], "facts.model_id", MODEL, 64);
      }
    }
  };
  return { bad, int, str, exact, list, head, content };
}

export function validateRecord(r: unknown): FieldCode[] {
  if (isObj(r) && r["schema"] === "worklog_record.v4") return validateV4(r);
  const errs: FieldCode[] = [];
  const { bad, int, str, exact, head, content } = checker(errs);
  if (!isObj(r)) return [{ path: "", code: "type" }];
  exact(r, HEAD, "", [...CONTENT, "reason_code"]);
  if (r["schema"] !== "worklog_record.v3") bad("schema", "enum");
  head(r);

  const kind = r["kind"];
  if (typeof kind !== "string" || !Object.hasOwn(FIELDS, kind)) {
    bad("kind", "enum");
    return errs;
  }
  const { must, may } = FIELDS[kind as RecordV3["kind"]];
  for (const k of must) if (r[k] === undefined) bad(k, "required");
  for (const k of [...CONTENT, "reason_code"]) if (r[k] !== undefined && !must.includes(k) && !may.includes(k)) bad(k, "forbidden_field");
  if (r["source"] === "past" && r["facts"] !== undefined) bad("facts", "forbidden_field");

  const has = (k: string): boolean => r[k] !== undefined;
  if (has("reason_code")) str(r["reason_code"], "reason_code", /^[a-z][a-z_]{0,39}$/, 40);
  if (has("project_ref")) str(r["project_ref"], "project_ref", UUID, 36);
  if (has("session_ref")) str(r["session_ref"], "session_ref", UUID, 36);
  if (has("consent_version")) str(r["consent_version"], "consent_version", /^/, 32);
  if (has("included") && typeof r["included"] !== "boolean") bad("included", "type");
  if (has("source") && !(kind === "withheld" ? WITHHELD_SOURCES : INSIGHT_SOURCES).includes(r["source"] as string)) bad("source", "enum");
  if (has("count")) int(r["count"], "count", 1, CAPS.items);
  const p = r["period"];
  if (p !== undefined) {
    if (!isObj(p)) bad("period", "type");
    else {
      exact(p, ["start", "end"], "period.");
      str(p["start"], "period.start", DATE, 10);
      str(p["end"], "period.end", DATE, 10);
    }
  }
  content(r);
  return errs;
}

// ---- Schema 4 (Owl v3 hardened, LLD section 4c): one report per job (hourly, daily, past), keyed by `job_id`.

export type JobReportKind = "hourly" | "daily" | "past";
export interface RecordV4 extends Head {
  schema: "worklog_record.v4";
  kind: JobReportKind | "project_choice" | "held" | "expired" | "withheld";
  rules_sha256: string;
  job_id?: string;
  window?: { from: string; to: string };
  outcome?: "insights" | "empty" | "gave_up";
  reason?: GaveUpReason;
  project_ref?: string;
  consent_version?: string;
  items?: Item[];
  skills?: string[];
  /** `hourly` with outcome `insights` only. */
  facts?: Facts;
  session_ref?: string;
  commit_ids?: string[];
  /** `project_choice` only. */
  included?: boolean;
  /** `withheld` only. */
  source?: "review" | "filter";
  count?: number;
}

const HOUR_TS = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:00:00Z$/;
const CONTENT_V4 = ["job_id", "window", "outcome", "reason", "project_ref", "consent_version", "items", "skills", "facts", "session_ref", "commit_ids", "included", "source", "count", "reason_code"];
const JOB_KINDS: readonly string[] = ["hourly", "daily", "past"];
const FIELDS_V4: Record<Exclude<RecordV4["kind"], JobReportKind>, string[]> = {
  project_choice: ["project_ref", "included", "consent_version"],
  withheld: ["source", "project_ref", "count", "consent_version"],
  held: ["reason_code"],
  expired: ["reason_code"],
};

/** What a schema 4 record of this kind and outcome must and may carry (contract RecordV4). */
function fieldsV4(kind: string, outcome: unknown): { must: string[]; may: string[] } {
  if (!JOB_KINDS.includes(kind)) return { must: FIELDS_V4[kind as keyof typeof FIELDS_V4], may: [] };
  const must = ["job_id", "window", "outcome", "project_ref", "consent_version"];
  if (outcome === "insights") return { must: [...must, "items"], may: ["skills", ...(kind === "hourly" ? ["facts", "session_ref", "commit_ids"] : [])] };
  if (outcome === "gave_up") return { must: [...must, "reason"], may: [] };
  return { must, may: [] };
}

function validateV4(r: Record<string, unknown>): FieldCode[] {
  const errs: FieldCode[] = [];
  const { bad, int, str, exact, head, content } = checker(errs);
  exact(r, HEAD, "", CONTENT_V4);
  head(r);
  const kind = r["kind"];
  if (typeof kind !== "string" || !(JOB_KINDS.includes(kind) || Object.hasOwn(FIELDS_V4, kind))) {
    bad("kind", "enum");
    return errs;
  }
  const { must, may } = fieldsV4(kind, r["outcome"]);
  for (const k of must) if (r[k] === undefined) bad(k, "required");
  for (const k of CONTENT_V4) if (r[k] !== undefined && !must.includes(k) && !may.includes(k)) bad(k, "forbidden_field");
  const has = (k: string): boolean => r[k] !== undefined;
  if (has("job_id")) str(r["job_id"], "job_id", HEX64, 64);
  if (has("project_ref")) str(r["project_ref"], "project_ref", HEX64, 64);
  if (has("outcome") && !["insights", "empty", "gave_up"].includes(r["outcome"] as string)) bad("outcome", "enum");
  if (has("reason") && !(GAVE_UP_REASONS as readonly unknown[]).includes(r["reason"])) bad("reason", "enum");
  if (has("reason_code")) str(r["reason_code"], "reason_code", /^[a-z][a-z_]{0,39}$/, 40);
  if (has("session_ref")) str(r["session_ref"], "session_ref", UUID, 36);
  if (has("consent_version")) str(r["consent_version"], "consent_version", /^/, 32);
  if (has("included") && typeof r["included"] !== "boolean") bad("included", "type");
  if (has("source") && !WITHHELD_SOURCES.includes(r["source"] as string)) bad("source", "enum");
  if (has("count")) int(r["count"], "count", 1, CAPS.items);
  const w = r["window"];
  if (w !== undefined) {
    if (!isObj(w)) bad("window", "type");
    else {
      exact(w, ["from", "to"], "window.");
      str(w["from"], "window.from", HOUR_TS, 20);
      str(w["to"], "window.to", HOUR_TS, 20);
      if (typeof w["from"] === "string" && typeof w["to"] === "string" && w["from"] >= w["to"]) bad("window", "range");
    }
  }
  content(r);
  return errs;
}
