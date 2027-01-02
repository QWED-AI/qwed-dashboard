import { useMutation } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { ApiError } from '../api/http';
import { useSession } from '../auth/session';
import { checkpointAnswer, downloadCheckpoint, FileRefused, readCheckpoint, readCheckpointFile, trailAnswer } from '../lib/checkpoint';
import { formatUtcLong } from '../lib/format';
import { describeError } from '../lib/useAuthedQuery';
import { signOutOnExpiredSession } from './ChainTrail';

/** A server's answer that is not a checkpoint, so none is offered to keep. */
class AnswerRefused extends Error {}

const NO_ROUTE = 'This server has no audit checkpoints. They need qwed-verification 16.0.0 or later (#578).';

/** One sentence for a failed request, by what was refused. */
function refusal(err: unknown): string {
  if (err instanceof FileRefused) return `${err.message} Nothing was sent.`;
  if (err instanceof AnswerRefused) return `The server’s answer could not be used. ${err.message}`;
  if (!(err instanceof ApiError)) return describeError(err);
  if (err.status === 404 || err.status === 405) return NO_ROUTE;
  if (err.status === 403) return `Only an owner or admin can use audit checkpoints. The server said: ${err.message}.`;
  if (err.status === 409 && err.message === 'audit_trail_does_not_verify') {
    return 'The server makes no checkpoint while an entry fails its check. Check the whole chain to see which.';
  }
  if (err.status === 409 && err.message === 'no_chained_entries') {
    return 'There is no entry in the audit chain yet, so there is nothing to make a checkpoint of.';
  }
  return describeError(err);
}

function Strong({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <p className="sub" style={{ color: 'var(--ink)', fontWeight: 600 }}>
      {children}
    </p>
  );
}

const timeOf = (issuedAt: number) => formatUtcLong(new Date(issuedAt * 1000).toISOString());

/**
 * Gets a signed checkpoint of the audit chain, and checks a kept one
 * (GET /audit/checkpoint, POST /audit/checkpoint/check, #119). The whole-chain
 * check cannot see that the newest entries were removed, because the shorter
 * chain still verifies; a checkpoint kept elsewhere can. Nothing is kept in
 * the browser.
 */
export function AuditCheckpoint() {
  const { api, token, signOut } = useSession();
  const onError = (err: unknown) => signOutOnExpiredSession(err, signOut);
  const get = useMutation({
    mutationFn: async (session: string) => {
      const answer = await api.getCheckpoint(session);
      const read = readCheckpoint(answer);
      if (typeof read === 'string') throw new AnswerRefused(read);
      return { answer, read };
    },
    onError,
  });
  const check = useMutation({
    mutationFn: async ({ session, file }: { session: string; file: File }) => {
      const read = await readCheckpointFile(file);
      // Checked as of when it was made, so one past its expiry still can be.
      return { read, answer: await api.checkCheckpoint(session, read.token, read.issuedAt) };
    },
    onError,
  });
  const made = get.data;
  const found = check.data && checkpointAnswer(check.data.answer, check.data.read);

  return (
    <section className="card" aria-labelledby="checkpoint-title">
      <h2 id="checkpoint-title">Audit checkpoint</h2>
      <p className="sub">
        A signed note of the chain’s newest entry. If the newest entries are removed later, the chain alone cannot show
        it; a kept checkpoint can.
      </p>
      <div>
        <button type="button" className="btn btn-sm" disabled={get.isPending || !token} onClick={() => token && get.mutate(token)}>
          {get.isPending ? 'Getting…' : 'Get a checkpoint'}
        </button>
      </div>
      {get.isError && (
        <p className="alert" role="alert">
          {refusal(get.error)}
        </p>
      )}
      {made && (
        <div aria-live="polite" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Strong>Checkpoint at record {made.read.entryId}</Strong>
          <p className="sub">
            {made.read.entries} {made.read.entries === 1 ? 'entry' : 'entries'} up to it, {timeOf(made.read.issuedAt)}.
          </p>
          <div>
            <button type="button" className="btn btn-sm" onClick={() => downloadCheckpoint(made.answer, made.read)}>
              Download the checkpoint
            </button>
          </div>
          <p className="hint" style={{ margin: 0 }}>
            Keep the file somewhere other than the server’s database. The dashboard does not keep it.
          </p>
        </div>
      )}
      <label className="field">
        <span>Check a kept checkpoint</span>
        <input
          type="file"
          className="file"
          accept=".json,application/json"
          disabled={check.isPending || !token}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file && token) check.mutate({ session: token, file });
            // The same file can then be chosen again.
            e.target.value = '';
          }}
        />
      </label>
      {check.isPending && <p className="hint">Checking…</p>}
      {check.isError && (
        <p className="alert" role="alert">
          {refusal(check.error)}
        </p>
      )}
      {check.data && found && (
        <div aria-live="polite" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <Strong>{found.headline}</Strong>
          <p className="sub">{found.detail}</p>
          <p className="sub">{trailAnswer(check.data.answer.trail_verifies)}</p>
          <p className="hint" style={{ margin: 0 }}>
            Checkpoint made {timeOf(check.data.read.issuedAt)}.
          </p>
        </div>
      )}
    </section>
  );
}
