import type { AuditCheckpoint } from '../api/types';
import { decode, isObj, seconds, str } from './attestation';
import { downloadFile } from './download';

// Reads an audit checkpoint (#119): the server's signed note of the newest
// entry of the audit chain. The dashboard reads what it names, and refuses a
// file that is not one before anything is sent. Whether the trail still holds
// it is the server's answer.

/** The header type of a checkpoint's token (qwed-verification attestation_formats.py). */
const CHECKPOINT_TYPE = 'qwed-checkpoint+jwt';
const CHECKPOINT_VERSION = '1.0';

/** A checkpoint file is about a kilobyte; anything much larger is not one. */
export const MAX_FILE_BYTES = 65_536;

const ENTRY_HASH = /^[0-9a-f]{64}$/;

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 1;

/** What a checkpoint names, read from its signed token. */
export interface ReadCheckpoint {
  token: string;
  audience: string;
  entryId: number;
  entries: number;
  /** Seconds since the epoch. */
  issuedAt: number;
}

export const NOT_A_CHECKPOINT = 'This is not a QWED audit checkpoint.';
export const DETAILS_DIFFER = 'This checkpoint’s details do not match what was signed, so the file was changed.';

/**
 * The checkpoint in a server's answer or a kept file, or why it is not one.
 * The details beside the token are not signed, so they must agree with it:
 * the server checks the token alone, and would not see them changed.
 */
export function readCheckpoint(value: unknown): ReadCheckpoint | string {
  if (!isObj(value)) return NOT_A_CHECKPOINT;
  const token = str(value.checkpoint);
  const decoded = token === null ? null : decode(token, CHECKPOINT_TYPE);
  if (token === null || decoded === null || typeof decoded === 'string') return NOT_A_CHECKPOINT;
  const { iat, qwed } = decoded.claims;
  if (!isObj(qwed) || !isObj(qwed.head)) return NOT_A_CHECKPOINT;
  if (qwed.version !== CHECKPOINT_VERSION) return 'The dashboard does not know this checkpoint’s format.';
  const { id, entry_hash: hash } = qwed.head;
  const { entries } = qwed;
  const audience = str(qwed.audience);
  const issuedAt = seconds(iat);
  if (!isCount(id) || !isCount(entries) || audience === null || issuedAt === null || !ENTRY_HASH.test(str(hash) ?? '')) {
    return NOT_A_CHECKPOINT;
  }
  const head = isObj(value.head) ? value.head : {};
  const agrees =
    head.id === String(id) &&
    head.entry_hash === hash &&
    value.entries === entries &&
    value.audience === audience &&
    value.issued_at === issuedAt;
  if (!agrees) return DETAILS_DIFFER;
  return { token, audience, entryId: id, entries, issuedAt };
}

/** A chosen file that is not sent, and why. */
export class FileRefused extends Error {}

/** The checkpoint in a kept file; throws FileRefused when it is not one. */
export async function readCheckpointFile(file: File): Promise<ReadCheckpoint> {
  if (file.size > MAX_FILE_BYTES) throw new FileRefused(NOT_A_CHECKPOINT);
  let value: unknown;
  try {
    value = JSON.parse(await file.text());
  } catch {
    throw new FileRefused(NOT_A_CHECKPOINT);
  }
  const read = readCheckpoint(value);
  if (typeof read === 'string') throw new FileRefused(read);
  return read;
}

/** Saves the server's answer as it gave it. */
export function downloadCheckpoint(answer: AuditCheckpoint, read: ReadCheckpoint): void {
  const day = new Date(read.issuedAt * 1000).toISOString().slice(0, 10);
  downloadFile([`${JSON.stringify(answer, null, 2)}\n`], 'application/json', `qwed-checkpoint-entry-${read.entryId}-${day}.json`);
}

/** What the server answered about a checkpoint, in words. An answer that is not an object says nothing. */
export function checkpointAnswer(answer: unknown, read: ReadCheckpoint): { headline: string; detail: string; trail: string } {
  const said = isObj(answer) ? answer : {};
  return { ...holdsAnswer(said.holds, said.reason, read), trail: trailAnswer(said.trail_verifies) };
}

function holdsAnswer(holds: unknown, reason: unknown, read: ReadCheckpoint): { headline: string; detail: string } {
  const upTo = `${read.entries} ${read.entries === 1 ? 'entry' : 'entries'}`;
  if (holds === true && reason === null) {
    return {
      headline: 'The trail still holds this checkpoint.',
      detail: `Record ${read.entryId} is there and unchanged, with ${upTo} up to it, as when the checkpoint was made. Entries written since are not part of it.`,
    };
  }
  if (holds !== false) {
    return { headline: 'The server’s answer could not be read.', detail: 'It does not say whether the trail holds this checkpoint.' };
  }
  switch (reason) {
    case 'checkpoint_head_missing_or_changed':
      return {
        headline: 'The trail does not hold this checkpoint.',
        detail: `Record ${read.entryId}, the newest when the checkpoint was made, is missing or was changed since.`,
      };
    case 'checkpoint_entries_changed':
      return {
        headline: 'The trail does not hold this checkpoint.',
        detail: `Record ${read.entryId} is there, but the number of entries up to it is no longer ${read.entries}.`,
      };
    case 'checkpoint_of_another_organisation':
      return {
        headline: 'This checkpoint is another organisation’s.',
        detail: `It was made for ${read.audience}, so it says nothing about your trail.`,
      };
    case 'checkpoint_invalid':
      return {
        headline: 'The server did not accept this checkpoint.',
        detail: 'It was changed, or this server does not have the key that signed it. This does not say whether the trail is whole.',
      };
    default:
      return {
        headline: 'The trail does not hold this checkpoint.',
        detail: `The server’s reason: ${typeof reason === 'string' ? reason : 'none given'}.`,
      };
  }
}

/** Whether every chained entry verifies now: the server's separate answer beside `holds`. */
function trailAnswer(verifies: unknown): string {
  if (verifies === true) return 'Every entry in the chain verifies now.';
  if (verifies === false) return 'Not every entry in the chain verifies now. Check the whole chain to see which.';
  return 'The server did not check the chain’s entries for this answer.';
}
