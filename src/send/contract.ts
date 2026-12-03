// Every path and reason code of contracts/openapi/ai-plugin.yaml (ReasonCode enum, docs 791384e), in ONE place. The contract is provisional on two points
// (coordinator, 2026-11-26): OAuth lives under /api/v1/oauth, and every error is an RFC 9457 problem with a lowercase
// `reason_code`. Changing either is an edit to this file only.
export const PATHS = {
  authorize: "/api/v1/oauth/authorize",
  token: "/api/v1/oauth/token",
  revoke: "/api/v1/oauth/revoke",
  installs: "/api/v1/connectors/ai-plugin/installs",
  records: "/api/v1/connectors/ai-plugin/records",
  rotate: (id: string): string => `/api/v1/connectors/ai-plugin/installs/${id}/rotate`,
  status: (id: string): string => `/api/v1/connectors/ai-plugin/installs/${id}/status`,
  root: (date: string): string => `/api/v1/connectors/ai-plugin/roots/${date}`,
  proof: (hash: string): string => `/api/v1/connectors/ai-plugin/receipts/${hash}/proof`,
} as const;

export const CLIENT_ID = "onepeek-worklog-plugin";
export const SCOPE = "worklog.capture";

export const REASONS = [
  "oauth_bad_request", "invalid_cursor", "invalid_token", "dpop_invalid", "dpop_nonce_required", "token_scope", "stepup_required", "not_signed_in",
  "key_revoked", "install_expired", "install_paused", "key_mismatch", "csrf_rejected", "not_found", "seq_gap", "seq_conflict", "prev_hash_mismatch",
  "install_limit", "reset_limit", "body_too_large", "unsupported_media_type", "duplicate_key", "int_range", "schema_invalid",
  "batch_too_large", "mixed_install", "wrong_env", "hash_mismatch", "bad_signature", "unknown_build", "unknown_prompt", "clock_ahead",
  "record_too_old", "usage_implausible", "no_text_consent", "content_held", "injection_screen", "scan_timeout", "no_insights_consent", "unknown_rules", "schema_retired", "rate_limited", "daily_cap", "gap_limit", "unavailable",
] as const;
export type Reason = (typeof REASONS)[number];

/** Refusals of the whole build: no record of it is taken until Owl is updated. */
export const BUILD_REASONS: readonly (Reason | undefined)[] = ["unknown_rules", "schema_retired", "unknown_build", "unknown_prompt"];

/** Which items and skills a 422 `refused_text` names (paths such as `/records/0/record/items/2`). Places only, never text. */
export function refusedText(body: unknown): { items: number[]; skills: number[] } {
  const codes = (body as { field_codes?: unknown } | undefined)?.field_codes;
  const out = { items: [] as number[], skills: [] as number[] };
  for (const f of Array.isArray(codes) ? (codes as ({ path?: unknown; code?: unknown } | null)[]) : []) {
    const m = f?.code === "refused_text" && typeof f.path === "string" ? /\brecord[./](items|skills)[./[](\d{1,3})(?!\d)/.exec(f.path) : null;
    if (m) out[m[1] as "items" | "skills"].push(Number(m[2]));
  }
  return out;
}

/** Read the reason out of an error body: `reason_code` (RFC 9457 extension), tolerating the older `reason` key and any case. Unknown text becomes undefined; a value from the request is never echoed. */
export function reasonOf(body: unknown): Reason | undefined {
  if (!body || typeof body !== "object") return undefined;
  const b = body as Record<string, unknown>;
  const raw = typeof b["reason_code"] === "string" ? b["reason_code"] : typeof b["reason"] === "string" ? b["reason"] : "";
  const v = raw.toLowerCase();
  return (REASONS as readonly string[]).includes(v) ? (v as Reason) : undefined;
}
