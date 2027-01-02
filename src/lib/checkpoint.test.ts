import { describe, expect, it } from 'vitest';
import { checkpointAnswerOf, HEAD_HASH } from '../test/attest';
import { checkpointAnswer, DETAILS_DIFFER, MAX_FILE_BYTES, NOT_A_CHECKPOINT, readCheckpoint, readCheckpointFile, type ReadCheckpoint } from './checkpoint';

const READ = readCheckpoint(checkpointAnswerOf()) as ReadCheckpoint;
const fileOf = (text: string) => new File([text], 'kept.json', { type: 'application/json' });

describe('readCheckpoint (#119)', () => {
  it('reads what the signed token names', () => {
    expect(READ).toMatchObject({ audience: 'org:1', entryId: 42, entries: 40, issuedAt: Date.UTC(2027, 0, 2, 9, 30) / 1000 });
  });

  it.each([
    ['null', null],
    ['a list', []],
    ['text', 'x'],
    ['an empty object', {}],
    ['a token that is not text', { ...checkpointAnswerOf(), checkpoint: 1 }],
    ['an empty token', { ...checkpointAnswerOf(), checkpoint: '' }],
    ['a token of two parts', { ...checkpointAnswerOf(), checkpoint: 'a.b' }],
    ['a token that does not decode', { ...checkpointAnswerOf(), checkpoint: 'a.b.c' }],
    ['a verdict’s attestation', checkpointAnswerOf({ header: { typ: 'qwed-attestation+jwt' } })],
    ['a document’s signature', checkpointAnswerOf({ header: { typ: 'qwed-context+jwt' } })],
    ['a typ in another case', checkpointAnswerOf({ header: { typ: 'QWED-CHECKPOINT+JWT' } })],
    ['an unsigned token', checkpointAnswerOf({ header: { alg: 'none' } })],
    ['no claims', checkpointAnswerOf({ claims: { qwed: undefined } })],
    ['no head', checkpointAnswerOf({ qwed: { head: undefined } })],
    ['a head id in text', checkpointAnswerOf({ qwed: { head: { id: '42', entry_hash: HEAD_HASH } } })],
    ['a head id of 0', checkpointAnswerOf({ qwed: { head: { id: 0, entry_hash: HEAD_HASH } } })],
    ['a fraction of an entry', checkpointAnswerOf({ qwed: { entries: 1.5 } })],
    ['no entries', checkpointAnswerOf({ qwed: { entries: 0 } })],
    ['a short hash', checkpointAnswerOf({ qwed: { head: { id: 42, entry_hash: 'a'.repeat(63) } } })],
    ['a hash with a newline', checkpointAnswerOf({ qwed: { head: { id: 42, entry_hash: `${HEAD_HASH}\n` } } })],
    ['no time', checkpointAnswerOf({ claims: { iat: undefined } })],
    ['a time no date holds', checkpointAnswerOf({ claims: { iat: 1e300 } })],
  ])('refuses %s', (_name, value) => {
    expect(readCheckpoint(value)).toBe(NOT_A_CHECKPOINT);
  });

  it('refuses a format it does not know', () => {
    expect(readCheckpoint(checkpointAnswerOf({ qwed: { version: '1.1' } }))).toBe('The dashboard does not know this checkpoint’s format.');
  });

  // The server checks the token alone, so it would answer that these hold.
  it.each([
    ['entry', { head: { id: '43', entry_hash: HEAD_HASH } }],
    ['entry hash', { head: { id: '42', entry_hash: 'b'.repeat(64) } }],
    ['head', { head: undefined }],
    ['number of entries', { entries: 41 }],
    ['organisation', { audience: 'org:2' }],
    ['time', { issued_at: 1 }],
    ['time in text', { issued_at: String(READ.issuedAt) }],
  ])('refuses one whose %s beside the token was changed', (_name, beside) => {
    expect(readCheckpoint(checkpointAnswerOf({ beside }))).toBe(DETAILS_DIFFER);
  });
});

describe('readCheckpointFile', () => {
  it('reads a saved answer, with a byte order mark or spaces around it', async () => {
    const text = JSON.stringify(checkpointAnswerOf(), null, 2);
    await expect(readCheckpointFile(fileOf(text))).resolves.toEqual(READ);
    await expect(readCheckpointFile(fileOf(`\ufeff${text}\r\n`))).resolves.toEqual(READ);
  });

  it.each(['', ' ', '{', 'qwed_live_secret', checkpointAnswerOf().checkpoint, `[${JSON.stringify(checkpointAnswerOf())}]`])('refuses the text %j', async (text) => {
    await expect(readCheckpointFile(fileOf(text))).rejects.toThrow(NOT_A_CHECKPOINT);
  });

  it('refuses a file too large to be one, and reads one at the limit', async () => {
    const text = JSON.stringify(checkpointAnswerOf());
    await expect(readCheckpointFile(fileOf(text.padEnd(MAX_FILE_BYTES)))).resolves.toEqual(READ);
    await expect(readCheckpointFile(fileOf(text.padEnd(MAX_FILE_BYTES + 1)))).rejects.toThrow(NOT_A_CHECKPOINT);
  });
});

describe('checkpointAnswer', () => {
  const say = (answer: unknown) => checkpointAnswer(answer, READ);

  it('says it holds only for a true answer with no reason', () => {
    expect(say({ holds: true, reason: null }).headline).toBe('The trail still holds this checkpoint.');
    for (const answer of [null, undefined, [], 'true', {}, { holds: 'true', reason: null }, { holds: 1, reason: null }, { holds: null, reason: null }, { holds: true }, { holds: true, reason: 'checkpoint_invalid' }]) {
      expect(say(answer).headline).toBe('The server’s answer could not be read.');
    }
  });

  it.each([
    ['checkpoint_head_missing_or_changed', 'The trail does not hold this checkpoint.', /^Record 42, .* is missing or was changed since\.$/],
    ['checkpoint_entries_changed', 'The trail does not hold this checkpoint.', /no longer 40\.$/],
    ['checkpoint_of_another_organisation', 'This checkpoint is another organisation’s.', /^It was made for org:1/],
    ['checkpoint_invalid', 'The server did not accept this checkpoint.', /does not say whether the trail is whole/],
    ['a_new_reason', 'The trail does not hold this checkpoint.', /^The server’s reason: a_new_reason\.$/],
    [null, 'The trail does not hold this checkpoint.', /none given/],
  ])('says what the reason %s means', (reason, headline, detail) => {
    const said = say({ holds: false, reason });
    expect(said.headline).toBe(headline);
    expect(said.detail).toMatch(detail);
  });

  it('says whether the chain verifies only for a true or false answer', () => {
    const trail = (trail_verifies: unknown) => say({ holds: true, reason: null, trail_verifies }).trail;
    expect(trail(true)).toBe('Every entry in the chain verifies now.');
    expect(trail(false)).toMatch(/^Not every entry/);
    for (const v of [null, undefined, 'true', 1]) expect(trail(v)).toMatch(/^The server did not check/);
  });
});
