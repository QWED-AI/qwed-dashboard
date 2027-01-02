import { describe, expect, it } from 'vitest';
import type { AuditLog } from '../api/types';
import { sha256Ref as ref } from '../test/attest';
import { engineVersionsLabel, readProofEvidence, rebuildProofRef } from './proofEvidence';
import { toRecord } from './result';

const TEXT = '{"claim":"2+2=4","is_valid":true}';
const REF = 'sha256:7f86bd67239c21ce8f71eddd767286070df57c12c576eae314a2b600cb50fac6';
const ENGINES = '{"python":"3.15.0","sqlglot":"30.1.0","sympy":"1.14.0","z3-solver":"5.5.0"}';

function read(fields: Partial<AuditLog>, result: unknown = { status: 'VERIFIED', proof_ref: REF }) {
  const log: AuditLog = {
    id: '1',
    request_input: 'q',
    verification_result: typeof result === 'string' ? result : JSON.stringify(result),
    engine_used: 'MATH',
    status: 'verified',
    created_at: '2027-01-02T10:00:00',
    ...fields,
  };
  return readProofEvidence(log, toRecord(log));
}

describe('readProofEvidence', () => {
  it('gives the text as returned, with the proof_ref', () => {
    expect(read({ proof_evidence: ` ${TEXT}\n` })).toEqual({ text: ` ${TEXT}\n`, proofRef: REF });
    expect(read({ proof_evidence: '' })).toEqual({ text: '', proofRef: REF });
  });

  it('reads a batch item’s proof_ref', () => {
    const item = { batch_job_id: 'j', item_status: 'completed', details: { result: { status: 'VERIFIED', proof_ref: REF } } };
    expect(read({ proof_evidence: TEXT }, item)).toEqual({ text: TEXT, proofRef: REF });
  });

  it.each<[string, Partial<AuditLog>, unknown, RegExp]>([
    ['no proof_ref', { proof_evidence: null, proof_evidence_chars: null }, { status: 'UNVERIFIABLE', proof_ref: null }, /has no proof_ref/],
    ['evidence but no proof_ref', { proof_evidence: TEXT }, { status: 'BLOCKED' }, /has no proof_ref/],
    ['a shortened result', { proof_evidence: TEXT }, { truncated: true }, /cannot be read here/],
    ['a result that is not JSON', { proof_evidence: TEXT }, 'nonsense', /cannot be read here/],
    ['evidence too long to store', { proof_evidence: null, proof_evidence_chars: 64_001, engine_versions: ENGINES }, undefined, /too long for the server to store: 64,001 characters/],
    ['a row from before', { proof_evidence: null, proof_evidence_chars: null, engine_versions: null }, undefined, /written before the server stored evidence/],
    ['a newer row without evidence', { proof_evidence: null, proof_evidence_chars: null, engine_versions: ENGINES }, undefined, /stored no evidence with this record/],
    ['an older server', {}, undefined, /does not return the evidence/],
  ])('says why there is nothing to rebuild: %s', (_name, fields, result, why) => {
    expect(read(fields, result)).toEqual({ missing: expect.stringMatching(why) as string });
  });
});

describe('rebuildProofRef', () => {
  // The first was stored by a 22.0.0 server for (a + b)**2 = a**2 + b**2; the second was hashed with Python.
  it.each([
    [
      '{"left_side":"(a + b)**2","right_side":"a**2 + b**2","simplified_difference":"2*a*b","verdict":"disproven"}',
      'sha256:9257e8fc68ab5da7a3ea450f3623b0440aed8d0636d5720b020bf4af7d3687d4',
    ],
    ['{"claim":"Σ x² ≤ 4 · ₹ 😀 é"}', 'sha256:b60f01b67b94004365574d9214d2e1ea9406ebba5386246fe193067dd6932558'],
  ])('gives the same hash as the server for %s', async (text, proofRef) => {
    expect(await rebuildProofRef(text, proofRef)).toMatchObject({ matches: true, rebuilt: proofRef });
  });

  it.each([
    ['plain text', TEXT],
    ['text that is not ASCII', '{"claim":"Σ x² ≤ 4 · ₹ 😀 é"}'],
    ['a leading byte order mark', `\uFEFF${TEXT}`],
    ['line ends and a NUL', 'a\r\nb\u0000c\n'],
    ['empty text', ''],
    ['the longest the server stores', '€'.repeat(64_000)],
  ])('matches for %s', async (_name, text) => {
    const found = await rebuildProofRef(text, await ref(text));
    expect(found).toMatchObject({ matches: true, rebuilt: await ref(text) });
    expect(found.detail).toContain('does not say the verdict is right');
  });

  it.each([
    ['one changed character', TEXT.replace('4', '5')],
    ['a trailing space', `${TEXT} `],
    ['a trailing newline', `${TEXT}\n`],
    ['the JSON laid out again', JSON.stringify(JSON.parse(TEXT), null, 2)],
    ['another case', TEXT.toUpperCase()],
    ['a look-alike letter', TEXT.replace('c', 'с')],
    ['a zero-width character', TEXT.replace('claim', 'cl\u200Baim')],
    ['the superscript for the digit', TEXT.replace('4', '⁴')],
    ['nothing', ''],
  ])('does not match for %s', async (_name, text) => {
    expect(await rebuildProofRef(text, REF)).toMatchObject({ matches: false, rebuilt: await ref(text) });
  });

  it('tells a letter from the same letter in parts', async () => {
    expect(await rebuildProofRef('e\u0301', await ref('\u00E9'))).toMatchObject({ matches: false });
  });

  it('does not let a lone surrogate stand for the character it would be hashed as', async () => {
    expect(await rebuildProofRef('\uD800', await ref('\uFFFD'))).toMatchObject({ matches: undefined, rebuilt: null });
  });

  it.each(['', 'sha256:', 'sha256:sample-41aa-3f90', REF.slice(0, -1), `${REF}0`, `${REF}\n`, REF.slice(7), REF.toUpperCase(), REF.replace('sha256', 'sha512')])(
    'does not compare with %j, which is not a SHA-256 reference',
    async (proofRef) => {
      expect(await rebuildProofRef(TEXT, proofRef)).toMatchObject({ matches: undefined, rebuilt: null });
    },
  );

  it('says so where the browser has no Web Crypto', async () => {
    // Off HTTPS and localhost, crypto.subtle is missing. A null stands in: undefined would take the default.
    const found = await rebuildProofRef(TEXT, REF, null as unknown as undefined);
    expect(found).toMatchObject({ matches: undefined, detail: 'This browser computes hashes only on HTTPS or on localhost.' });
  });
});

describe('engineVersionsLabel', () => {
  it.each([
    [ENGINES, 'python 3.15.0, sqlglot 30.1.0, sympy 1.14.0, z3-solver 5.5.0'],
    ['{"python":"3.15.0","z3-solver":null}', 'python 3.15.0, z3-solver not installed'],
    ['{"python":3,"sympy":{"a":1}}', 'python 3, sympy {"a":1}'],
    [null, 'not recorded'],
    [undefined, 'not recorded'],
    ['', 'not recorded'],
    ['{}', 'not recorded'],
    ['python 3.15', 'python 3.15 (not readable)'],
    ['["sympy"]', '["sympy"] (not readable)'],
    ['null', 'null (not readable)'],
  ])('%j reads as %j', (stored, label) => {
    expect(engineVersionsLabel(stored)).toBe(label);
  });
});
