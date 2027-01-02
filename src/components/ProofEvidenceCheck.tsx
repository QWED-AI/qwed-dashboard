import { useMutation } from '@tanstack/react-query';
import { rebuildProofRef, type ProofEvidence } from '../lib/proofEvidence';
import { Mark } from './ChainCheck';
import { Icon } from './Icon';

/**
 * Rebuilds the record's proof_ref from the evidence the server stored with it
 * (#120). The hash is computed in the browser; nothing is sent.
 */
export function ProofEvidenceCheck({ evidence }: Readonly<{ evidence: ProofEvidence }>) {
  const check = useMutation({
    mutationFn: ({ text, proofRef }: { text: string; proofRef: string }) => rebuildProofRef(text, proofRef),
  });
  // A refresh can bring other evidence: neither a result nor a failure for the earlier text is shown for it.
  const current =
    'text' in evidence && check.variables?.text === evidence.text && check.variables.proofRef === evidence.proofRef;
  const found = current ? check.data : undefined;

  return (
    <section className="card" aria-labelledby="evidence-check-title">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icon name="shield" />
        <h2 id="evidence-check-title">Evidence</h2>
      </div>

      {'missing' in evidence ? (
        <p className="sub" style={{ margin: 0 }}>
          {evidence.missing}
        </p>
      ) : (
        <>
          <button type="button" className="btn" onClick={() => check.mutate(evidence)} disabled={check.isPending}>
            {found ? 'Rebuild again' : 'Rebuild the proof_ref'}
          </button>
          <span className="hint">
            Computes the SHA-256 of the evidence in your browser and compares it with the record’s proof_ref. The
            Evidence tab shows the text.
          </span>
        </>
      )}

      {current && check.isError && (
        <p className="alert" role="alert">
          The proof_ref could not be rebuilt.
        </p>
      )}

      {found && (
        <div className="check" aria-live="polite">
          <Mark ok={found.matches} />
          <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
            <strong>{found.headline}</strong>
            <span className="muted" style={{ fontSize: 12 }}>
              {found.detail}
            </span>
            {found.rebuilt && (
              <span className="mono" style={{ fontSize: 11.5, overflowWrap: 'anywhere' }}>
                {found.rebuilt}
              </span>
            )}
          </span>
        </div>
      )}
    </section>
  );
}
