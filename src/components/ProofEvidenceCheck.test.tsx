// @vitest-environment jsdom
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { demoApi } from '../api/demo';
import type { AuditLog } from '../api/types';
import type { ProofEvidence } from '../lib/proofEvidence';
import { renderApp } from '../test/render';
import { ProofEvidenceCheck } from './ProofEvidenceCheck';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const TEXT = '{"claim":"2² = 4 ₹","is_valid":true}';
const REF = 'sha256:67e5b7830b942d01d7dd0fba01937d0bcd72a2e6e17a72dc043ee7081b587088';

const row = (fields: Partial<AuditLog> = {}): AuditLog => ({
  id: '1',
  request_input: 'q',
  verification_result: JSON.stringify({ status: 'VERIFIED', agent_message: 'ok', proof_ref: REF }),
  engine_used: 'MATH',
  status: 'verified',
  created_at: '2027-01-02T10:00:00',
  engine_versions: '{"python":"3.15.0","sympy":"1.14.0"}',
  proof_evidence: TEXT,
  proof_evidence_chars: TEXT.length,
  ...fields,
});

async function open(log: AuditLog) {
  vi.spyOn(demoApi, 'getLog').mockResolvedValue(log);
  renderApp(<App />, { route: '/records/1' });
  return within(await screen.findByRole('region', { name: 'Evidence' }));
}

describe('the evidence on a record (#120)', () => {
  it('rebuilds the proof_ref, and sends nothing to do it', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    const card = await open(row());
    await userEvent.click(card.getByRole('button', { name: 'Rebuild the proof_ref' }));
    expect(await card.findByText('The evidence gives this proof_ref.')).toBeTruthy();
    expect(card.getByText(/does not say the verdict is right/)).toBeTruthy();
    expect(card.getByText(REF)).toBeTruthy();
    expect(fetched).not.toHaveBeenCalled();
  });

  it('says when one character differs', async () => {
    const other = TEXT.replace('4', '5');
    const card = await open(row({ proof_evidence: other }));
    await userEvent.click(card.getByRole('button', { name: 'Rebuild the proof_ref' }));
    expect(await card.findByText('The evidence does not give this proof_ref.')).toBeTruthy();
    expect(card.getByText('sha256:ae49c6e23e43b7210679111f8de8e9eafabc8f44cc1f9c62266345e4b09cded5')).toBeTruthy();
  });

  it('offers no check without evidence, and says why in both places', async () => {
    const card = await open(row({ proof_evidence: null, proof_evidence_chars: 70_000 }));
    const why = /too long for the server to store: 70,000 characters/;
    expect(card.getByText(why)).toBeTruthy();
    expect(card.queryByRole('button')).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: 'Evidence' }));
    expect(within(screen.getByRole('tabpanel', { name: 'Evidence' })).getByText(why)).toBeTruthy();
  });

  it('shows the text as it was returned, and the engine versions', async () => {
    await open(row());
    expect(screen.getByText('python 3.15.0, sympy 1.14.0')).toBeTruthy();
    await userEvent.click(screen.getByRole('tab', { name: 'Evidence' }));
    expect(within(screen.getByRole('region', { name: 'Evidence text' })).getByText(TEXT)).toBeTruthy();
  });

  it('shows evidence of many lines exactly, without an element for each line', async () => {
    const text = `\n a\r\n${'\n'.repeat(60_000)}b `;
    await open(row({ proof_evidence: text }));
    await userEvent.click(screen.getByRole('tab', { name: 'Evidence' }));
    const box = screen.getByRole('region', { name: 'Evidence text' });
    expect(box.textContent).toBe(text);
    expect(box.querySelectorAll('*').length).toBeLessThan(5);
  });

  /** The card, with buttons that replace its evidence or take it away, as a refresh of the record can. */
  function Refreshed() {
    const [evidence, setEvidence] = useState<ProofEvidence>({ text: TEXT, proofRef: REF });
    return (
      <>
        <button type="button" onClick={() => setEvidence({ text: `${TEXT} `, proofRef: REF })}>Refresh</button>
        <button type="button" onClick={() => setEvidence({ missing: 'Gone.' })}>Remove</button>
        <ProofEvidenceCheck evidence={evidence} />
      </>
    );
  }

  it.each(['Refresh', 'Remove'])('does not show a failure for earlier evidence after: %s', async (change) => {
    vi.spyOn(globalThis.crypto.subtle, 'digest').mockRejectedValue(new Error('failed'));
    const user = userEvent.setup();
    renderApp(<Refreshed />);
    await user.click(screen.getByRole('button', { name: 'Rebuild the proof_ref' }));
    expect((await screen.findByRole('alert')).textContent).toBe('The proof_ref could not be rebuilt.');
    await user.click(screen.getByRole('button', { name: change }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not show a result for evidence a refresh replaced', async () => {
    const user = userEvent.setup();
    renderApp(<Refreshed />);
    await user.click(screen.getByRole('button', { name: 'Rebuild the proof_ref' }));
    await screen.findByText('The evidence gives this proof_ref.');
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(screen.queryByText('The evidence gives this proof_ref.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Rebuild the proof_ref' }));
    expect(await screen.findByText('The evidence does not give this proof_ref.')).toBeTruthy();
  });
});
