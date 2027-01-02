// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentType } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkpointAnswerOf } from '../test/attest';
import { LIVE_TOKEN, renderApp, SESSION_KEY } from '../test/render';
import { useSession } from '../auth/session';
import { ActivitySummaryCard } from './ActivitySummary';
import { AuditCheckpoint } from './AuditCheckpoint';
import { ChainTrail } from './ChainTrail';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function serve(response: Response) {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function card(live = true) {
  renderApp(<AuditCheckpoint />, { live });
  return within(await screen.findByRole('region', { name: 'Audit checkpoint' }));
}

async function get(live = true) {
  const c = await card(live);
  await userEvent.setup().click(c.getByRole('button', { name: 'Get a checkpoint' }));
  return c;
}

const kept = (value: unknown = checkpointAnswerOf()) => new File([JSON.stringify(value)], 'kept.json', { type: 'application/json' });

async function check(file: File, live = true) {
  const c = await card(live);
  await userEvent.setup().upload(c.getByLabelText('Check a kept checkpoint'), file);
  return c;
}

describe('getting a checkpoint (#119)', () => {
  it('shows what it names, and downloads the answer as the server gave it', async () => {
    const answer = checkpointAnswerOf();
    const fetchMock = serve(json(answer));
    const c = await get();

    expect(await c.findByText('Checkpoint at record 42')).toBeTruthy();
    expect(c.getByText('40 entries up to it, 2027-01-02 09:30:00 UTC.')).toBeTruthy();
    expect(c.getByText(/somewhere other than the server’s database/)).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('/api/audit/checkpoint');
    expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${LIVE_TOKEN}`);

    const blobs: Blob[] = [];
    let name = '';
    vi.stubGlobal('URL', { ...URL, createObjectURL: (b: Blob) => (blobs.push(b), 'blob:x'), revokeObjectURL: vi.fn() });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      name = this.download;
    });
    await userEvent.setup().click(c.getByRole('button', { name: 'Download the checkpoint' }));
    expect(name).toBe('qwed-checkpoint-entry-42-2027-01-02.json');
    expect(JSON.parse(await (blobs[0] as Blob).text())).toEqual(answer);
    // Nothing of it stays in the browser.
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(answer.checkpoint);
  });

  it.each([
    [409, 'audit_trail_does_not_verify', /makes no checkpoint while an entry fails its check/],
    [409, 'no_chained_entries', /no entry in the audit chain yet/],
    [403, 'Insufficient permissions for this operation', /^Only an owner or admin can use audit checkpoints/],
    [404, 'Not Found', /They need qwed-verification 16\.0\.0 or later/],
  ])('explains a %i %s', async (status, detail, text) => {
    serve(json({ detail }, status));
    const c = await get();
    expect((await c.findByRole('alert')).textContent).toMatch(text);
    expect(c.queryByRole('button', { name: 'Download the checkpoint' })).toBeNull();
  });

  it('offers no download of an answer that is not a checkpoint', async () => {
    serve(json({ checkpoint: 'x' }));
    const c = await get();
    expect((await c.findByRole('alert')).textContent).toMatch(/not a QWED audit checkpoint/);
    expect(c.queryByRole('button', { name: 'Download the checkpoint' })).toBeNull();
  });

  it('signs out when the session has expired', async () => {
    serve(json({ detail: 'Invalid or expired token' }, 401));
    await get();
    await waitFor(() => expect(sessionStorage.getItem(SESSION_KEY)).toBeNull());
  });

  it('is refused for the sample chain, which has an entry that fails', async () => {
    const c = await get(false);
    expect((await c.findByRole('alert')).textContent).toMatch(/while an entry fails its check/);
  });
});

/** Shows the card only while signed in, as the app does, with a way out and in again. */
function SignedInOnly({ card: Card }: Readonly<{ card: ComponentType }>) {
  const { token, signOut, signInDemo } = useSession();
  return token ? (
    <>
      <button type="button" onClick={signOut}>Leave</button>
      <Card />
    </>
  ) : (
    <button type="button" onClick={() => void signInDemo()}>Return</button>
  );
}

it.each([
  ['Get a checkpoint', AuditCheckpoint],
  ['Check the whole chain', ChainTrail],
  ['Load the 90-day summary', ActivitySummaryCard],
])('a late 401 to "%s" does not sign out the next session', async (button, Card) => {
  let answer: (r: Response) => void = () => {};
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
  const user = userEvent.setup();
  renderApp(<SignedInOnly card={Card} />, { live: true });
  await user.click(await screen.findByRole('button', { name: button }));
  await user.click(screen.getByRole('button', { name: 'Leave' }));
  await user.click(screen.getByRole('button', { name: 'Return' }));
  await screen.findByRole('button', { name: 'Leave' });

  answer(json({ detail: 'Invalid or expired token' }, 401));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByRole('button', { name: 'Leave' })).toBeTruthy();
  expect(sessionStorage.getItem(SESSION_KEY)).not.toBeNull();
});

describe('checking a kept checkpoint (#119)', () => {
  it('sends the token and when it was made, and says it holds', async () => {
    const fetchMock = serve(json({ holds: true, reason: null, trail_verifies: true }));
    const answer = checkpointAnswerOf();
    const c = await check(kept(answer));

    expect(await c.findByText('The trail still holds this checkpoint.')).toBeTruthy();
    expect(c.getByText('Every entry in the chain verifies now.')).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect([url, init?.method]).toEqual(['/api/audit/checkpoint/check', 'POST']);
    expect(JSON.parse(String(init?.body))).toEqual({ checkpoint: answer.checkpoint, at: answer.issued_at });
  });

  it('keeps the two answers apart: it can hold while an entry fails', async () => {
    serve(json({ holds: true, reason: null, trail_verifies: false }));
    const c = await check(kept());
    expect(await c.findByText('The trail still holds this checkpoint.')).toBeTruthy();
    expect(c.getByText(/^Not every entry in the chain verifies now/)).toBeTruthy();
  });

  it('says when the newest entries were removed', async () => {
    serve(json({ holds: false, reason: 'checkpoint_head_missing_or_changed', trail_verifies: true }));
    const c = await check(kept());
    expect(await c.findByText('The trail does not hold this checkpoint.')).toBeTruthy();
    expect(c.getByText(/is missing or was changed since/)).toBeTruthy();
    expect(c.getByText('Every entry in the chain verifies now.')).toBeTruthy();
  });

  it.each([
    ['another file', { api_key: 'qwed_live_secret' }, /not a QWED audit checkpoint\. Nothing was sent\./],
    ['a changed one', checkpointAnswerOf({ beside: { entries: 12 } }), /details do not match what was signed/],
  ])('sends nothing for %s', async (_name, value, text) => {
    const fetchMock = serve(json({ holds: true, reason: null, trail_verifies: true }));
    const c = await check(kept(value));
    expect((await c.findByRole('alert')).textContent).toMatch(text);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('drops the last answer when the next file is refused', async () => {
    serve(json({ holds: true, reason: null, trail_verifies: true }));
    const c = await check(kept());
    await c.findByText('The trail still holds this checkpoint.');
    await userEvent.setup().upload(c.getByLabelText('Check a kept checkpoint'), kept({}));
    expect(await c.findByRole('alert')).toBeTruthy();
    expect(c.queryByText('The trail still holds this checkpoint.')).toBeNull();
  });

  it.each([null, [], 'yes', 1])('says it could not read the answer %j', async (body) => {
    serve(json(body));
    const c = await check(kept());
    expect(await c.findByText('The server’s answer could not be read.')).toBeTruthy();
    expect(c.getByText(/^The server did not check the chain/)).toBeTruthy();
  });

  it.each([404, 405])('names the release an older server needs (%i)', async (status) => {
    serve(json({ detail: 'Not Found' }, status));
    const c = await check(kept());
    expect((await c.findByRole('alert')).textContent).toMatch(/16\.0\.0 or later/);
  });
});
