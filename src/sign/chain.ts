import { createHash } from "node:crypto";
import type { RecordV2, RecordV3, RecordV4 } from "../record/schema.js";
import { canonicalize } from "./jcs.js";
import { b64u, verifySig, type KeyAlg, type PublicJwk, type Signer } from "./keys.js";

export const GENESIS = "0".repeat(64);

export interface SignedRecord {
  record: RecordV2 | RecordV3 | RecordV4;
  record_hash: string;
  sig: string;
  sig_alg: KeyAlg;
}

export const hashRecord = (r: RecordV2 | RecordV3 | RecordV4): Buffer => createHash("sha256").update(canonicalize(r), "utf8").digest();

/** AIP-D1: record_hash = sha256(RFC8785(record)); sig is made over the 32 raw digest bytes. */
export function signRecord(record: RecordV3 | RecordV4, signer: Signer): SignedRecord {
  const digest = hashRecord(record);
  return { record, record_hash: digest.toString("hex"), sig: b64u(signer.sign(digest)), sig_alg: signer.alg };
}

export function verifyEnvelope(e: SignedRecord, jwk: PublicJwk): boolean {
  const digest = hashRecord(e.record);
  return digest.toString("hex") === e.record_hash && verifySig(jwk, digest, Buffer.from(e.sig, "base64url"));
}

/** Walk a chain in order; return the seq of the first bad entry, or undefined when the whole chain holds. */
/** `stored`: places whose record only the server holds (a lost receipt); their hash still links the chain. */
export function firstBadSeq(chain: SignedRecord[], jwk: PublicJwk, stored: ReadonlyMap<number, { prev_hash: string; record_hash: string }> = new Map()): number | undefined {
  let prev = GENESIS;
  let seq = 0;
  for (const e of chain) {
    seq += 1;
    for (let gap = stored.get(seq); gap && e.record.seq !== seq; gap = stored.get(seq)) {
      if (gap.prev_hash !== prev) return seq;
      prev = gap.record_hash;
      seq += 1;
    }
    if (e.record.seq !== seq || e.record.prev_hash !== prev || !verifyEnvelope(e, jwk)) return e.record.seq;
    prev = e.record_hash;
  }
  return undefined;
}
