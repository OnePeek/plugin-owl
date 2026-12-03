// The ReasonCode enum of contracts/openapi/ai-plugin.yaml, in ONE place (send/contract.ts re-exports it). A leaf file: the
// hooks read it for the status report without loading the sender.
export const REASONS = [
  "oauth_bad_request", "invalid_cursor", "invalid_token", "dpop_invalid", "dpop_nonce_required", "token_scope", "stepup_required", "not_signed_in",
  "key_revoked", "install_expired", "install_paused", "key_mismatch", "csrf_rejected", "not_found", "seq_gap", "seq_conflict", "prev_hash_mismatch",
  "install_limit", "reset_limit", "body_too_large", "unsupported_media_type", "duplicate_key", "int_range", "schema_invalid",
  "batch_too_large", "mixed_install", "wrong_env", "hash_mismatch", "bad_signature", "unknown_build", "unknown_prompt", "clock_ahead",
  "record_too_old", "usage_implausible", "no_text_consent", "content_held", "injection_screen", "scan_timeout", "no_insights_consent", "unknown_rules", "schema_retired", "rate_limited", "daily_cap", "gap_limit", "unavailable",
] as const;
export type Reason = (typeof REASONS)[number];
