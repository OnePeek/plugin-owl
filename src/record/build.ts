// Allow-list construction (AIP-A1, A2, E1): a record is put together field by field from a checked draft. A field that is not
// named here cannot leave this computer; the tool's own chat id is not one of them.
import type { ToolId } from "../adapters/types.js";
import type { Choice } from "../project/choices.js";
import type { ReadyDraft } from "../insight/types.js";
import type { KeyStoreKind } from "../sign/keys.js";
import type { JobKind, JobWindow } from "../jobs/id.js";
import type { Report } from "../jobs/states.js";
import type { GaveUpReason } from "../reasons.js";
import type { Item } from "../insight/types.js";
import type { RecordV3, RecordV4 } from "./schema.js";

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
  | ({ kind: "withheld" } & Required<Pick<RecordV3, "source" | "project_ref" | "count" | "consent_version">>)
  | JobContent;

/** Schema 4: the one report of a job (LLD section 4c). Content exists only for outcome `insights`. */
export type JobContent = { kind: JobKind; job_id: string; window: JobWindow; project_ref: string; consent_version: string } & (
  | { outcome: "insights"; items: Item[]; skills?: string[] }
  | { outcome: "empty" }
  | { outcome: "gave_up"; reason: GaveUpReason }
);

const JOB_KINDS: readonly string[] = ["hourly", "daily", "past"];
export const isJobContent = (c: Content | undefined): c is JobContent => c !== undefined && JOB_KINDS.includes(c.kind);

/** A job's report as content. An item the person was asked about (`ask_user`) and kept goes with `asked: true`. */
export function jobContent(job: { id: string; kind: JobKind; project_ref: string; window: JobWindow }, report: Report, consentVersion: string): JobContent {
  const base = { kind: job.kind, job_id: job.id, window: { from: job.window.from, to: job.window.to }, project_ref: job.project_ref, consent_version: consentVersion };
  if (report.outcome === "gave_up") return { ...base, outcome: "gave_up", reason: report.reason };
  if (report.outcome === "empty" || report.items.length === 0) return { ...base, outcome: "empty" };
  return { ...base, outcome: "insights", items: report.items.map(({ topic, text, ask_user }) => ({ topic, text, asked: ask_user })), ...(report.skills.length === 0 ? {} : { skills: [...report.skills] }) };
}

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
  return { schema: "worklog_record.v3", kind, ...fields(m) };
}

function fields(m: BuildMeta): Pick<RecordV3, "env" | "audience" | "install_id" | "seq" | "prev_hash" | "created_at_device" | "key_store" | "plugin_version" | "plugin_build_sha256" | "rules_sha256" | "tool" | "tool_version"> {
  return { env: m.env, audience: "onepeek-ai-plugin", install_id: m.install_id, seq: m.seq, prev_hash: m.prev_hash, created_at_device: m.created_at_device, key_store: m.key_store, plugin_version: m.plugin_version, plugin_build_sha256: m.plugin_build_sha256, rules_sha256: m.rules_sha256, tool: m.tool, tool_version: m.tool_version };
}

export function buildContent(m: BuildMeta, c: JobContent): RecordV4;
export function buildContent(m: BuildMeta, c: Exclude<Content, JobContent>): RecordV3;
export function buildContent(m: BuildMeta, c: Content): RecordV3 | RecordV4;
export function buildContent(m: BuildMeta, c: Content): RecordV3 | RecordV4 {
  if (isJobContent(c)) return buildJob(m, c);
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

/** Schema 4 job report, field by field. */
function buildJob(m: BuildMeta, c: JobContent): RecordV4 {
  const r: RecordV4 = { schema: "worklog_record.v4", kind: c.kind, ...fields(m), job_id: c.job_id, window: { from: c.window.from, to: c.window.to }, outcome: c.outcome, project_ref: c.project_ref, consent_version: c.consent_version };
  if (c.outcome === "gave_up") r.reason = c.reason;
  if (c.outcome === "insights") {
    r.items = c.items.map(({ topic, text, asked }) => ({ topic, text, asked }));
    if (c.skills !== undefined && c.skills.length > 0) r.skills = [...c.skills];
  }
  return r;
}

/** The content-free entry that stands in for a record that will not be sent (held by the server, or aged out). Schema 4
 * (contract RecordV4: `held` and `expired` carry `reason_code` and nothing else), so it outlives the v3 retirement. */
export function buildGap(m: BuildMeta, kind: "held" | "expired", reason: string): RecordV4 {
  return { schema: "worklog_record.v4", kind, ...fields(m), reason_code: reason };
}
