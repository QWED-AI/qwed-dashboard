import { describe, expect, it } from 'vitest';
import type { Jwks } from '../api/types';
import { DID, keyPair, part, sha256Ref, signAttestation } from '../test/attest';
import { attestationHeadline, checkAttestation, type AttestationReport, type StoredFacts } from './attestation';

const NOW = 1_793_000_000;
const REQUEST = '2 + 2 = 5';
const STORED: StoredFacts = { request: REQUEST, verdict: 'VERIFIED', proofRef: 'sha256:7fa3', admissionWord: 'BLOCKED', verifierVersion: '22.0.0', organisationId: '1' };
const KID = `${DID}#thumb`;

async function setup() {
  const { privateKey, jwk } = await keyPair(KID);
  const jwks: Jwks = { keys: [jwk] };
  const sign = (o: { kid?: string; header?: object; claims?: object; qwed?: object } = {}) =>
    signAttestation(privateKey, { kid: KID, request: REQUEST, now: NOW, ...o });
  return { sign, jwks };
}

const states = (r: AttestationReport) => Object.fromEntries(r.items.map((i) => [i.id, i.state]));

describe('checkAttestation', () => {
  it('passes a token the server signed that matches the record', async () => {
    const { sign, jwks } = await setup();
    const r = await checkAttestation(await sign(), jwks, STORED, NOW);
    expect(r.problem).toBeNull();
    expect(states(r)).toEqual({
      signature: 'pass',
      issuer: 'pass',
      format: 'pass',
      request: 'pass',
      verdict: 'pass',
      proof: 'pass',
      admission: 'pass',
      expiry: 'pass',
    });
    expect(attestationHeadline(r)).toBe('The attestation checks out: the server signed it, and it matches this record.');
    expect(r.kid).toBe(KID);
    expect(r.expiresAt).toBe(NOW + 86_400);
  });

  it('fails the signature when the claims were changed after signing', async () => {
    const { sign, jwks } = await setup();
    const [h, , s] = (await sign()).split('.');
    const forged = part({ iss: DID, sub: await sha256Ref('2 + 2 = 4'), iat: NOW, exp: NOW + 60, jti: 'x', qwed: { version: '1.0', result: { status: 'VERIFIED' } } });
    const r = await checkAttestation(`${h}.${forged}.${s}`, jwks, STORED, NOW);
    expect(states(r).signature).toBe('fail');
    expect(attestationHeadline(r)).toMatch(/^The signature does not match/);
  });

  it('fails the signature when another key signed it under the same kid', async () => {
    const { jwks } = await setup();
    const other = await keyPair(KID);
    const r = await checkAttestation(await signAttestation(other.privateKey, { kid: KID, request: REQUEST, now: NOW }), jwks, STORED, NOW);
    expect(states(r).signature).toBe('fail');
  });

  it('cannot check the signature when the server no longer has the key', async () => {
    const { sign, jwks } = await setup();
    const r = await checkAttestation(await sign({ kid: `${DID}#rotated` }), jwks, STORED, NOW);
    expect(states(r).signature).toBe('unknown');
    expect(r.items.find((i) => i.id === 'signature')?.detail).toMatch(/rotated, or the server signs with a key it makes per process/);
    expect(attestationHeadline(r)).toBe('The signature cannot be checked: the server no longer has this key.');
  });

  it('says when a signed attestation has expired', async () => {
    const { sign, jwks } = await setup();
    const r = await checkAttestation(await sign({ claims: { exp: NOW - 1 } }), jwks, STORED, NOW);
    expect(states(r)).toMatchObject({ signature: 'pass', expiry: 'fail' });
    expect(attestationHeadline(r)).toBe('The server signed this attestation, and it matches this record, but it has expired.');
  });

  it('never says it checks out when the attestation states no expiry', async () => {
    const { sign, jwks } = await setup();
    const r = await checkAttestation(await sign({ claims: { exp: undefined } }), jwks, STORED, NOW);
    expect(states(r)).toMatchObject({ signature: 'pass', expiry: 'unknown' });
    expect(attestationHeadline(r)).toBe('The server signed this attestation, and it matches this record, but it states no expiry.');
  });

  it('names a claim it could not compare in the headline of an expired attestation', async () => {
    const { sign, jwks } = await setup();
    const r = await checkAttestation(await sign({ claims: { exp: NOW - 1 }, qwed: { proof_hash: undefined } }), jwks, STORED, NOW);
    expect(states(r)).toMatchObject({ proof: 'unknown', expiry: 'fail' });
    expect(attestationHeadline(r)).toBe('The server signed this attestation, but it has expired, and some claims could not be compared.');
  });

  it('treats a time a Date cannot hold as not stated, so formatting it cannot throw', async () => {
    const { sign, jwks } = await setup();
    const r = await checkAttestation(await sign({ claims: { iat: 1e20, exp: -1e20 } }), jwks, STORED, NOW);
    expect(r.issuedAt).toBeNull();
    expect(r.expiresAt).toBeNull();
    expect(states(r).expiry).toBe('unknown');
  });

  it('fails each claim that does not match what the record stored', async () => {
    const { sign, jwks } = await setup();
    const r = await checkAttestation(
      await sign(),
      jwks,
      { ...STORED, request: '2 + 2 = 4', verdict: 'UNVERIFIABLE', proofRef: 'sha256:other', admissionWord: 'ADMIT' },
      NOW,
    );
    expect(states(r)).toMatchObject({ signature: 'pass', request: 'fail', verdict: 'fail', proof: 'fail', admission: 'fail' });
    expect(r.items.find((i) => i.id === 'verdict')?.detail).toBe('The attestation says VERIFIED; the record stored UNVERIFIABLE.');
    expect(attestationHeadline(r)).toBe('The server signed this attestation, but it does not match this record.');
  });

  it('fails the issuer when it is not the key’s owner', async () => {
    const { sign, jwks } = await setup();
    const r = await checkAttestation(await sign({ claims: { iss: 'did:qwed:node:other' } }), jwks, STORED, NOW);
    expect(states(r)).toMatchObject({ signature: 'pass', issuer: 'fail' });
  });

  it('leaves a claim unchecked when either side is missing', async () => {
    const { sign, jwks } = await setup();
    const r = await checkAttestation(await sign({ qwed: { proof_hash: undefined } }), jwks, { ...STORED, admissionWord: null }, NOW);
    expect(states(r)).toMatchObject({ proof: 'unknown', admission: 'unknown' });
    expect(attestationHeadline(r)).toBe('The server signed this attestation; some claims could not be compared.');
  });

  it('refuses a token of another type and a malformed token', async () => {
    const { sign, jwks } = await setup();
    const context = await checkAttestation(await sign({ header: { typ: 'qwed-context+jwt' } }), jwks, STORED, NOW);
    expect(context.problem).toMatch(/^The stored attestation is not a verdict attestation/);
    expect(context.items).toEqual([]);
    expect((await checkAttestation('not-a-jwt', jwks, STORED, NOW)).problem).toBe('The stored attestation is not a JWT.');
    expect((await checkAttestation('a.b.c', jwks, STORED, NOW)).problem).toBe('The stored attestation could not be read.');
  });

  it('says when the browser has no Web Crypto', async () => {
    const { sign, jwks } = await setup();
    // Off HTTPS and localhost, crypto.subtle is missing.
    const r = await checkAttestation(await sign(), jwks, STORED, NOW, null as unknown as undefined);
    expect(r.problem).toBe('This browser checks signatures only on HTTPS or on localhost.');
  });
});

// A natural-language verdict covers the expression the model translated the
// request into, and qwed-verification signs that expression (core/trust.py).
// Seen on a staging server: for "What is 15% of 240?" the sub was the hash of
// "0.15 * 240" (#85).
describe('checkAttestation, on a natural-language verdict', () => {
  const QUESTION = 'What is 15% of 240?';
  const EXPRESSION = '0.15 * 240';
  const NL: StoredFacts = { ...STORED, request: QUESTION, translatedExpression: EXPRESSION };

  it('compares the attestation with the translated expression, not the request', async () => {
    const { privateKey, jwk } = await keyPair(KID);
    const token = await signAttestation(privateKey, { kid: KID, request: EXPRESSION, now: NOW });
    const r = await checkAttestation(token, { keys: [jwk] }, NL, NOW);
    const item = r.items.find((i) => i.id === 'request');
    expect(item).toEqual({
      id: 'request',
      label: 'About the translated expression',
      state: 'pass',
      detail: `${await sha256Ref(EXPRESSION)}, the expression 0.15 * 240, which the model translated the request into. The server verified and signed this expression, not the request.`,
    });
    expect(attestationHeadline(r)).toBe('The attestation checks out: the server signed it, and it matches this record.');
    // Compared with the request, the same token would not match.
    const asRequest = await checkAttestation(token, { keys: [jwk] }, { ...NL, translatedExpression: null }, NOW);
    expect(states(asRequest).request).toBe('fail');
  });

  it('says the server signed the expression only when the signature checks out', async () => {
    const { privateKey } = await keyPair(KID);
    const token = await signAttestation(privateKey, { kid: KID, request: EXPRESSION, now: NOW });
    // Checked with another key under the same kid, then with no key for it.
    const other = await keyPair(KID);
    for (const jwks of [{ keys: [other.jwk] }, { keys: [] }]) {
      const r = await checkAttestation(token, jwks, NL, NOW);
      expect(states(r).signature).not.toBe('pass');
      const item = r.items.find((i) => i.id === 'request');
      expect(item?.state).toBe('pass');
      expect(item?.detail).toBe(
        `${await sha256Ref(EXPRESSION)}, the expression 0.15 * 240, which the model translated the request into. The server verified this expression, not the request.`,
      );
    }
  });

  it('fails an attestation about another statement', async () => {
    const { privateKey, jwk } = await keyPair(KID);
    const token = await signAttestation(privateKey, { kid: KID, request: QUESTION, now: NOW });
    const r = await checkAttestation(token, { keys: [jwk] }, NL, NOW);
    const item = r.items.find((i) => i.id === 'request');
    expect(item?.label).toBe('About the translated expression');
    expect(item?.state).toBe('fail');
    expect(item?.detail).toBe(`The attestation says ${await sha256Ref(QUESTION)}; the record stored ${await sha256Ref(EXPRESSION)}.`);
  });
});

// Format 1.1 (qwed-verification 15.0.0) also signs the QWED version that
// decided the result and the organisation it was issued to (#118).
describe('checkAttestation, on the token’s format', () => {
  const V1_1 = { version: '1.1', verifier_version: '22.0.0', audience: 'org:1', proof_encoding: 'canonical-json-1' };
  const CHECKS_OUT = 'The attestation checks out: the server signed it, and it matches this record.';

  async function check(qwed: object, stored: Partial<StoredFacts> = {}, header: object = {}) {
    const { sign, jwks } = await setup();
    return checkAttestation(await sign({ qwed, header }), jwks, { ...STORED, ...stored }, NOW);
  }
  const detail = (r: AttestationReport, id: string) => r.items.find((i) => i.id === id)?.detail;

  it('passes a 1.1 token issued to this organisation by the record’s version', async () => {
    const r = await check(V1_1);
    expect(states(r)).toMatchObject({ signature: 'pass', format: 'pass', audience: 'pass', verifier: 'pass' });
    expect(detail(r, 'format')).toBe('Version 1.1. The proof_ref was computed as canonical-json-1.');
    expect(attestationHeadline(r)).toBe(CHECKS_OUT);
  });

  it('passes a 1.1 token that does not state how the proof_ref was computed', async () => {
    const r = await check({ ...V1_1, proof_encoding: undefined });
    expect(detail(r, 'format')).toBe('Version 1.1. It does not state how the proof_ref was computed.');
    expect(attestationHeadline(r)).toBe(CHECKS_OUT);
  });

  it.each(['canonical-json-2', 'Canonical-JSON-1', '', null, 1])('says it does not know a proof_ref computed as %j', async (proof_encoding) => {
    const r = await check({ ...V1_1, proof_encoding });
    expect(detail(r, 'format')).toBe(
      `Version 1.1. It says the proof_ref was computed as ${JSON.stringify(proof_encoding)}, which the dashboard does not know.`,
    );
    // The proof_ref the token states is still compared with the record's.
    expect(states(r)).toMatchObject({ format: 'pass', proof: 'pass' });
  });

  it('does not call a 1.0 token incomplete for claims its format never had', async () => {
    const r = await check({ version: '1.0' });
    expect(states(r)).not.toHaveProperty('audience');
    expect(states(r)).not.toHaveProperty('verifier');
    expect(detail(r, 'format')).toMatch(/^Version 1\.0, which does not state/);
    expect(attestationHeadline(r)).toBe(CHECKS_OUT);
  });

  // Signed by the server's own key each time: only the format stops them.
  it.each(['1.2', '2.0', '1', '1.10', '1.1.0', ' 1.1', '1.1 ', '1.1\n', 'v1.1', '１.１', '1\u200b.1', '', 1.1, 1, null, undefined, ['1.1'], { v: '1.1' }])(
    'refuses a token of version %j',
    async (version) => {
      const r = await check({ ...V1_1, version });
      expect(r.problem).toMatch(/^The dashboard does not know this attestation’s format/);
      expect(r.items).toEqual([]);
      expect(attestationHeadline(r)).not.toMatch(/checks out|matches this record/);
    },
  );

  it('refuses a token with no qwed claims', async () => {
    const { sign, jwks } = await setup();
    const r = await checkAttestation(await sign({ claims: { qwed: undefined } }), jwks, STORED, NOW);
    expect(r.problem).toMatch(/^The dashboard does not know this attestation’s format \(no version it can read\)/);
  });

  it.each([undefined, null, '', 22, '22.0', '22.0.0.0', '022.0.0', '22.0.0 ', '22.0.0\n', 'v22.0.0', '22.0.0rc1', '２２.0.0', '1234567.0.0'])(
    'refuses a 1.1 token whose verifier_version is %j',
    async (verifier_version) => {
      const r = await check({ ...V1_1, verifier_version });
      expect(r.problem).toBe('The stored attestation is not a valid 1.1 attestation: it does not name the QWED version that decided it.');
    },
  );

  it.each([null, '', 1, 'org:', 'org:0', 'org:01', 'org:-1', 'org:1 ', ' org:1', 'org:1\n', 'ORG:1', 'org:１', 'оrg:1', 'org:1,org:2', `org:${'1'.repeat(19)}`, ['org:1']])(
    'refuses a 1.1 token whose audience is %j',
    async (audience) => {
      const r = await check({ ...V1_1, audience });
      expect(r.problem).toBe('The stored attestation is not a valid 1.1 attestation: the audience it names is not an organisation.');
    },
  );

  it.each(['org:2', 'org:11', 'org:10', `org:${'1'.repeat(18)}`])('fails a token issued to %s', async (audience) => {
    const r = await check({ ...V1_1, audience });
    expect(states(r)).toMatchObject({ signature: 'pass', audience: 'fail' });
    expect(detail(r, 'audience')).toBe(`The attestation was issued to ${audience}; you are signed in to org:1.`);
    expect(attestationHeadline(r)).toBe('The server signed this attestation, but it does not match this record.');
  });

  it('fails a token another QWED version decided', async () => {
    const r = await check(V1_1, { verifierVersion: '21.0.0' });
    expect(states(r)).toMatchObject({ audience: 'pass', verifier: 'fail' });
    expect(detail(r, 'verifier')).toBe('The attestation says 22.0.0; the record stored 21.0.0.');
  });

  it('leaves the comparison open when a side is not known, and says so', async () => {
    const unnamed = await check({ ...V1_1, audience: undefined });
    expect(states(unnamed).audience).toBe('unknown');
    const noVersion = await check(V1_1, { verifierVersion: null });
    expect(states(noVersion).verifier).toBe('unknown');
    for (const organisationId of [null, '', 'demo', '01', '1 ']) {
      const r = await check(V1_1, { organisationId });
      expect(states(r).audience).toBe('unknown');
      expect(attestationHeadline(r)).toBe('The server signed this attestation; some claims could not be compared.');
    }
  });

  it('refuses a critical header extension it does not know', async () => {
    const r = await check(V1_1, {}, { crit: ['b64'] });
    expect(r.problem).toBe('The attestation names a critical header extension the dashboard does not support.');
  });
});
