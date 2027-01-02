import type { Jwk, Jwks, Verdict } from '../api/types';

// Checks the attestation a record stored (#39): the JWT the server signs for a
// VERIFIED result. It runs in the browser with the server's public keys, the
// way any consumer can check one: the ES256 signature, the header type, the
// issuer, the expiry, the token's format (#118), and whether the claims agree
// with what the record stored. It reports what it found; it never works out a verdict or an
// admission.

/** The header type of a verdict's attestation (qwed-verification attestation.py). */
export const ATTESTATION_TYPE = 'qwed-attestation+jwt';

export type CheckState = 'pass' | 'fail' | 'unknown';

export interface AttestationItem {
  /** `document` is a Verification Context document's signature only (#54). */
  id: 'signature' | 'issuer' | 'format' | 'audience' | 'verifier' | 'request' | 'document' | 'verdict' | 'proof' | 'admission' | 'expiry';
  label: string;
  state: CheckState;
  detail: string;
}

export interface AttestationReport {
  /** Why nothing could be checked, or null when the checks ran. */
  problem: string | null;
  items: AttestationItem[];
  kid: string | null;
  issuer: string | null;
  /** Seconds since the epoch, as the token states them; null when absent or not a time a Date can hold. */
  issuedAt: number | null;
  expiresAt: number | null;
}

/** What the record stored, to compare the claims with. */
export interface StoredFacts {
  request: string;
  verdict: Verdict | null;
  proofRef: string | null;
  /** The admission word as the server stored it: ADMIT, or BLOCKED for DENY. */
  admissionWord: string | null;
  /** The QWED version that wrote the record, or null when it was not recorded. */
  verifierVersion: string | null;
  /** The signed-in user's organisation, whose records these are; the server sends its number as text. */
  organisationId: string | null;
  /** For a natural-language verdict, the expression the attestation is about instead of the request. */
  translatedExpression?: string | null;
}

type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
export const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** The largest time a Date can hold, in seconds: a larger one throws when formatted. */
const MAX_SECONDS = 8.64e12;
export const seconds = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_SECONDS ? v : null;

/** Base64url to bytes; throws on text that is not base64url. */
function fromBase64Url(part: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(part)) throw new Error('not base64url');
  const b64 = part.replaceAll('-', '+').replaceAll('_', '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  // atob gives one character per byte, each below 256.
  return Uint8Array.from(bin, (c) => c.codePointAt(0) ?? 0);
}

function decodeJson(part: string): Obj | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(fromBase64Url(part)));
    return isObj(value) ? value : null;
  } catch {
    return null;
  }
}

export async function sha256Ref(subtle: SubtleCrypto, text: string): Promise<string> {
  const digest = new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return `sha256:${Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export const failed = (problem: string): AttestationReport => ({
  problem,
  items: [],
  kid: null,
  issuer: null,
  issuedAt: null,
  expiresAt: null,
});

const isoOf = (s: number) => new Date(s * 1000).toISOString().replace('.000Z', 'Z');

/** One comparison of a claim with what the record stored. */
export function compare(
  id: AttestationItem['id'],
  label: string,
  claim: string | null,
  stored: string | null,
  what: string,
): AttestationItem {
  if (claim === null) return { id, label, state: 'unknown', detail: `The attestation does not state ${what}.` };
  if (stored === null) return { id, label, state: 'unknown', detail: `The record did not store ${what}.` };
  if (claim === stored) return { id, label, state: 'pass', detail: claim };
  return { id, label, state: 'fail', detail: `The attestation says ${claim}; the record stored ${stored}.` };
}

/**
 * Whether the attestation is about this record's request. A natural-language
 * verdict covers the expression the model translated the request into, and
 * the server signs that expression instead (qwed-verification core/trust.py).
 * The record's scope says the server verified the expression; only a
 * signature that checks out says the server signed it.
 */
async function requestItem(
  subtle: SubtleCrypto,
  sub: string | null,
  stored: StoredFacts,
  signed: boolean,
): Promise<AttestationItem> {
  const expression = stored.translatedExpression ?? null;
  if (expression === null) {
    return compare('request', 'About this record’s request', sub, await sha256Ref(subtle, stored.request), 'a request');
  }
  const item = compare('request', 'About the translated expression', sub, await sha256Ref(subtle, expression), 'an expression');
  if (item.state !== 'pass') return item;
  const did = signed ? 'verified and signed' : 'verified';
  return {
    ...item,
    detail: `${item.detail}, the expression ${expression}, which the model translated the request into. The server ${did} this expression, not the request.`,
  };
}

export interface Decoded {
  header: Obj;
  claims: Obj;
  signingInput: string;
  signature: string;
}

// The formats of a verdict's token, by its qwed.version (qwed-verification
// core/attestation_formats.py). A token of any other version is refused: what
// its claims mean is not known here. 1.0 is what servers before 15.0.0 sign.
const V1_0 = '1.0';
const V1_1 = '1.1';
/** How a 1.1 token says its proof_ref was computed, where it says so. */
const PROOF_ENCODING = 'canonical-json-1';

// Both as the server reads them: X.Y.Z with no leading zero, and an
// organisation's number, with nothing before or after.
const VERIFIER_VERSION = /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/;
const ORGANISATION_NUMBER = /^[1-9]\d{0,17}$/;
const AUDIENCE = /^org:[1-9]\d{0,17}$/;

/** Why a verdict token's claims are not of a format the dashboard knows, or null when they are. */
function formatProblem(qwed: Obj): string | null {
  const { version } = qwed;
  if (version === V1_0) return null;
  if (version !== V1_1) {
    const named = typeof version === 'string' ? `version ${JSON.stringify(version)}` : 'no version it can read';
    return `The dashboard does not know this attestation’s format (${named}), so it cannot check it. It knows ${V1_0} and ${V1_1}.`;
  }
  if (!VERIFIER_VERSION.test(str(qwed.verifier_version) ?? '')) {
    return 'The stored attestation is not a valid 1.1 attestation: it does not name the QWED version that decided it.';
  }
  if ('audience' in qwed && !AUDIENCE.test(str(qwed.audience) ?? '')) {
    return 'The stored attestation is not a valid 1.1 attestation: the audience it names is not an organisation.';
  }
  return null;
}

/** Whether the token was issued to the signed-in organisation. */
function audienceItem(claim: string | null, organisationId: string | null): AttestationItem {
  const item = (state: CheckState, detail: string): AttestationItem => ({ id: 'audience', label: 'Issued to your organisation', state, detail });
  if (claim === null) return item('unknown', 'The attestation does not state an organisation.');
  if (organisationId === null || !ORGANISATION_NUMBER.test(organisationId)) {
    return item('unknown', `The attestation was issued to ${claim}. The dashboard does not know your organisation’s number.`);
  }
  const own = `org:${organisationId}`;
  if (claim === own) return item('pass', claim);
  return item('fail', `The attestation was issued to ${claim}; you are signed in to ${own}.`);
}

/**
 * What the token's format lets it state. A 1.0 token has no claim for the
 * QWED version or the organisation, so there is nothing to compare, and that
 * leaves no check undone. The server reads those claims from a 1.1 token only.
 */
function formatItems(qwed: Obj, stored: StoredFacts): AttestationItem[] {
  const label = 'A format the dashboard knows';
  if (qwed.version === V1_0) {
    const detail = 'Version 1.0, which does not state the QWED version that decided the result or the organisation it was issued to.';
    return [{ id: 'format', label, state: 'pass', detail }];
  }
  // Another encoding does not make another format (qwed-verification
  // attestation_formats.py), so it is named, and fails nothing.
  let proof = 'It does not state how the proof_ref was computed.';
  if (qwed.proof_encoding === PROOF_ENCODING) proof = `The proof_ref was computed as ${PROOF_ENCODING}.`;
  else if ('proof_encoding' in qwed) proof = `It says the proof_ref was computed as ${JSON.stringify(qwed.proof_encoding)}, which the dashboard does not know.`;
  return [
    { id: 'format', label, state: 'pass', detail: `Version 1.1. ${proof}` },
    audienceItem(str(qwed.audience), stored.organisationId),
    compare('verifier', 'Decided by the record’s QWED version', str(qwed.verifier_version), stored.verifierVersion, 'a QWED version'),
  ];
}

/** The token's parts, or why it cannot be checked: `type` is the header typ it must have, `kind` names it. */
export function decode(token: string, type = ATTESTATION_TYPE, kind = 'a verdict attestation'): Decoded | string {
  const parts = token.split('.');
  const [h, p, s] = parts;
  if (parts.length !== 3 || h === undefined || p === undefined || s === undefined) return 'The stored attestation is not a JWT.';
  const header = decodeJson(h);
  const claims = decodeJson(p);
  if (!header || !claims) return 'The stored attestation could not be read.';
  if (header.alg !== 'ES256' || header.typ !== type) {
    return `The stored attestation is not ${kind} (alg ${String(header.alg)}, typ ${String(header.typ)}).`;
  }
  return { header, claims, signingInput: `${h}.${p}`, signature: s };
}

const SIGNATURE_LABEL = 'Signed with the server’s key';

/** The ES256 signature, checked with the JWKS key named by the token's kid. */
export async function signatureItem(subtle: SubtleCrypto, key: Jwk | undefined, token: Decoded): Promise<AttestationItem> {
  if (!key) {
    return {
      id: 'signature',
      label: SIGNATURE_LABEL,
      state: 'unknown',
      detail:
        'The server’s keys do not include this key. It was rotated, or the server signs with a key it makes per process and has restarted since.',
    };
  }
  let valid = false;
  try {
    const publicKey = await subtle.importKey(
      'jwk',
      { kty: key.kty, crv: key.crv, x: key.x, y: key.y },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const signature = fromBase64Url(token.signature);
    valid =
      signature.length === 64 &&
      (await subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        publicKey,
        signature,
        new TextEncoder().encode(token.signingInput),
      ));
  } catch {
    valid = false;
  }
  return {
    id: 'signature',
    label: SIGNATURE_LABEL,
    state: valid ? 'pass' : 'fail',
    detail: valid
      ? 'The ES256 signature matches the server’s public key.'
      : 'The signature does not match the server’s public key: the token was changed, or another key signed it.',
  };
}

export function expiryItem(expiresAt: number | null, now: number): AttestationItem {
  const label = 'Not expired';
  if (expiresAt === null) return { id: 'expiry', label, state: 'unknown', detail: 'The attestation states no expiry the dashboard can read.' };
  if (now < expiresAt) return { id: 'expiry', label, state: 'pass', detail: `Valid until ${isoOf(expiresAt)}.` };
  return {
    id: 'expiry',
    label,
    state: 'fail',
    detail: `Expired at ${isoOf(expiresAt)}. A consumer no longer accepts it; the signature still shows what the server signed.`,
  };
}

/** The JWKS key a token's kid names, and the DID that owns it. */
export function keyOf(jwks: Jwks, kid: string | null): { key: Jwk | undefined; keyOwner: string | null } {
  // The key ID is the issuer's DID and the key's thumbprint, "<did>#<thumbprint>".
  return { key: jwks.keys.find((k) => kid !== null && k.kid === kid), keyOwner: kid?.split('#')[0] ?? null };
}

/**
 * Checks a stored attestation against the server's keys and the record.
 * `subtle` is the browser's Web Crypto, which exists only on HTTPS and on
 * localhost; `now` is in seconds.
 */
export async function checkAttestation(
  token: string,
  jwks: Jwks,
  stored: StoredFacts,
  now: number,
  subtle: SubtleCrypto | undefined = globalThis.crypto?.subtle,
): Promise<AttestationReport> {
  if (!subtle) return failed('This browser checks signatures only on HTTPS or on localhost.');
  const decoded = decode(token);
  if (typeof decoded === 'string') return failed(decoded);

  const { header, claims } = decoded;
  // A QWED server names no critical extension; one the check does not know must not be ignored.
  if ('crit' in header) return failed('The attestation names a critical header extension the dashboard does not support.');
  const kid = str(header.kid);
  const issuer = str(claims.iss);
  const expiresAt = seconds(claims.exp);
  const qwed = isObj(claims.qwed) ? claims.qwed : {};
  const problem = formatProblem(qwed);
  if (problem !== null) return failed(problem);
  const result = isObj(qwed.result) ? qwed.result : {};
  const { key, keyOwner } = keyOf(jwks, kid);

  const signature = await signatureItem(subtle, key, decoded);
  const items: AttestationItem[] = [
    signature,
    compare('issuer', 'Issued by the key’s owner', issuer, keyOwner, 'an issuer'),
    ...formatItems(qwed, stored),
    await requestItem(subtle, str(claims.sub), stored, signature.state === 'pass'),
    compare('verdict', 'States the stored verdict', str(result.status), stored.verdict, 'a verdict'),
    compare('proof', 'States the stored proof_ref', str(qwed.proof_hash), stored.proofRef, 'a proof_ref'),
    compare('admission', 'States the stored admission', str(qwed.admission), stored.admissionWord, 'an admission'),
    expiryItem(expiresAt, now),
  ];
  return { problem: null, items, kid, issuer, issuedAt: seconds(claims.iat), expiresAt };
}

/**
 * One sentence for the whole check. It says "checks out" only when every
 * check passed; a check that could not be made stays named in it.
 */
export function attestationHeadline(report: AttestationReport): string {
  if (report.problem) return report.problem;
  const state = (id: AttestationItem['id']) => report.items.find((i) => i.id === id)?.state;
  if (state('signature') === 'fail') return 'The signature does not match: this is not the attestation the server signed.';
  if (state('signature') === 'unknown') return 'The signature cannot be checked: the server no longer has this key.';
  const claims = report.items.filter((i) => i.id !== 'signature' && i.id !== 'expiry');
  if (claims.some((i) => i.state === 'fail')) return 'The server signed this attestation, but it does not match this record.';
  const partial = claims.some((i) => i.state === 'unknown');
  if (state('expiry') === 'fail') {
    return partial
      ? 'The server signed this attestation, but it has expired, and some claims could not be compared.'
      : 'The server signed this attestation, and it matches this record, but it has expired.';
  }
  if (partial) return 'The server signed this attestation; some claims could not be compared.';
  if (state('expiry') === 'unknown') return 'The server signed this attestation, and it matches this record, but it states no expiry.';
  return 'The attestation checks out: the server signed it, and it matches this record.';
}
