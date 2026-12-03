// Allow-list construction (AIP-A1, A2, E1): a record is put together field by field from a checked draft. A field that is not
// named here cannot leave this computer; the tool's own chat id is not one of them.
import type { ToolId } from "../adapters/types.js";
import type { Choice } from "../project/choices.js";
import type { ReadyDraft } from "../insight/types.js";
import type { KeyStoreKind } from "../sign/keys.js";
import type { RecordV3 } from "./schema.js";

export interface BuildMeta {
  tool: ToolId;
  env: "local" | "preprod" | "prod";
  install_id: string;
  seq: number;
  prev_hash: string;
  created_at_device: string;
  key_store: KeyStoreKind;
  plugin_version: string;
  plugin_build_sha256: string;
  rules_sha256: string;
  tool_version: string;
}

/** The parts of a record only the person's work fills in. */
export type Content =
  | ({ kind: "insights" } & Required<Pick<RecordV3, "source" | "period" | "project_ref" | "items" | "consent_version">> & Pick<RecordV3, "session_ref" | "skills" | "facts" | "commit_ids">)
  | ({ kind: "project_choice" } & Required<Pick<RecordV3, "project_ref" | "included" | "consent_version">>)
  | ({ kind: "withheld" } & Required<Pick<RecordV3, "source" | "project_ref" | "count" | "consent_version">>);

/** The content of a draft. A draft saved without a consent version goes with the one that counts now (`current`). */
export function insightContent(d: ReadyDraft, current: string): Content {
  const consentVersion = d.consentVersion ?? current;
  if (d.withheld) return { kind: "withheld", source: d.withheld.source, project_ref: d.projectId, count: d.withheld.count, consent_version: consentVersion };
  return {
    kind: "insights",
    source: d.source,
    period: { start: d.periodStart, end: d.periodEnd },
    project_ref: d.projectId,
    items: d.items.map(({ topic, text, asked }) => ({ topic, text, asked })),
    consent_version: consentVersion,
    ...(d.sessionRef === undefined ? {} : { session_ref: d.sessionRef }),
    ...(d.skills.length === 0 ? {} : { skills: [...d.skills] }),
    ...(d.facts === undefined || d.source === "past" ? {} : { facts: { started_at_device: d.facts.started_at_device, ended_at_device: d.facts.ended_at_device, turn_count: d.facts.turn_count, ...(d.facts.model_id === undefined ? {} : { model_id: d.facts.model_id }) } }),
    ...(d.commitIds.length === 0 ? {} : { commit_ids: [...d.commitIds] }),
  };
}

export function choiceContent(c: Pick<Choice, "ref" | "included">, consentVersion: string): Content {
  return { kind: "project_choice", project_ref: c.ref, included: c.included, consent_version: consentVersion };
}

function head(m: BuildMeta, kind: RecordV3["kind"]): RecordV3 {
  return { schema: "worklog_record.v3", kind, env: m.env, audience: "onepeek-ai-plugin", install_id: m.install_id, seq: m.seq, prev_hash: m.prev_hash, created_at_device: m.created_at_device, key_store: m.key_store, plugin_version: m.plugin_version, plugin_build_sha256: m.plugin_build_sha256, rules_sha256: m.rules_sha256, tool: m.tool, tool_version: m.tool_version };
}

export function buildContent(m: BuildMeta, c: Content): RecordV3 {
  const r = head(m, c.kind);
  r.project_ref = c.project_ref;
  r.consent_version = c.consent_version;
  if (c.kind === "project_choice") {
    r.included = c.included;
    return r;
  }
  if (c.kind === "withheld") {
    r.source = c.source;
    r.count = c.count;
    return r;
  }
  r.source = c.source;
  r.period = { start: c.period.start, end: c.period.end };
  r.items = c.items.map(({ topic, text, asked }) => ({ topic, text, asked }));
  if (c.session_ref !== undefined) r.session_ref = c.session_ref;
  if (c.skills !== undefined && c.skills.length > 0) r.skills = [...c.skills];
  if (c.facts !== undefined && c.source !== "past") r.facts = { ...c.facts };
  if (c.commit_ids !== undefined) r.commit_ids = [...c.commit_ids];
  return r;
}

/** The content-free entry that stands in for a record that will not be sent (held by the server, or aged out). */
export function buildGap(m: BuildMeta, kind: "held" | "expired", reason: string): RecordV3 {
  const r = head(m, kind);
  r.reason_code = reason;
  return r;
}
