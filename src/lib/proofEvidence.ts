import type { AuditLog } from '../api/types';
import { sha256Ref } from './attestation';
import type { LedgerRecord } from './result';

// The text a record's proof_ref is the SHA-256 of (qwed-verification #578).
// Since 16.0.0 the server stores it with the record and returns it exactly as
// it was hashed, so a reader can rebuild the proof_ref in the browser.

const PROOF_REF = /^sha256:[0-9a-f]{64}$/;

/** What there is to rebuild a proof_ref from, or why there is nothing. */
export type ProofEvidence = { text: string; proofRef: string } | { missing: string };

export function readProofEvidence(log: AuditLog, record: LedgerRecord): ProofEvidence {
  const { proofRef, shape } = record.result;
  const text = log.proof_evidence;
  if (!proofRef) {
    if (shape === 'truncated' || shape === 'unknown') {
      return { missing: 'The stored result cannot be read here, so there is no proof_ref to compare with.' };
    }
    return { missing: 'This record has no proof_ref, so there is nothing to rebuild.' };
  }
  if (typeof text === 'string') return { text, proofRef };
  const chars = log.proof_evidence_chars;
  if (typeof chars === 'number') {
    return { missing: `The evidence was too long for the server to store: ${chars.toLocaleString('en-US')} characters.` };
  }
  if (text === undefined) {
    return { missing: 'This server does not return the evidence. qwed-verification 16.0.0 and later do.' };
  }
  // The server began to store both in the same release, so a row with engine
  // versions is not an old one.
  if (typeof log.engine_versions === 'string') {
    return { missing: 'The server stored no evidence with this record, so its proof_ref cannot be rebuilt here.' };
  }
  return { missing: 'This record was written before the server stored evidence (qwed-verification 16.0.0).' };
}

/** Whether the text is one UTF-8 can hold. A lone surrogate would be hashed as another character. */
function isWellFormed(text: string): boolean {
  try {
    encodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
}

export interface RebuiltProofRef {
  /** Undefined when the two could not be compared. */
  matches: boolean | undefined;
  headline: string;
  detail: string;
  /** What the evidence hashes to, when it was hashed. */
  rebuilt: string | null;
}

const notCompared = (detail: string): RebuiltProofRef => ({
  matches: undefined,
  headline: 'The proof_ref could not be rebuilt.',
  detail,
  rebuilt: null,
});

/** SHA-256 of the evidence, exactly as returned, against the record's proof_ref. */
export async function rebuildProofRef(
  text: string,
  proofRef: string,
  subtle: SubtleCrypto | undefined = globalThis.crypto?.subtle,
): Promise<RebuiltProofRef> {
  if (!subtle) return notCompared('This browser computes hashes only on HTTPS or on localhost.');
  if (!PROOF_REF.test(proofRef)) return notCompared('The record’s proof_ref is not written as a SHA-256.');
  if (!isWellFormed(text)) return notCompared('The evidence holds text that UTF-8 cannot write.');
  const rebuilt = await sha256Ref(subtle, text);
  if (rebuilt === proofRef) {
    return {
      matches: true,
      headline: 'The evidence gives this proof_ref.',
      detail: 'This evidence is what the proof_ref commits to. That does not say the verdict is right.',
      rebuilt,
    };
  }
  return {
    matches: false,
    headline: 'The evidence does not give this proof_ref.',
    detail: 'This is not the evidence the proof_ref commits to: one of the two is not as it was written.',
    rebuilt,
  };
}

/**
 * The engine releases installed in the server that wrote the row (#578), by
 * the names it gives them. It stores them as JSON text; text that is not a
 * JSON object is shown as stored.
 */
export function engineVersionsLabel(stored: string | null | undefined): string {
  if (!stored) return 'not recorded';
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    value = null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return `${stored} (not readable)`;
  const names = Object.entries(value).map(([name, version]) => {
    if (version === null) return `${name} not installed`;
    return `${name} ${typeof version === 'string' ? version : JSON.stringify(version)}`;
  });
  return names.length > 0 ? names.join(', ') : 'not recorded';
}
