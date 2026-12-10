// @vitest-environment jsdom
/**
 * waitForPopupResult when window.opener is lost (Google/Microsoft COOP):
 * the result must still arrive over BroadcastChannel or localStorage,
 * only for the matching nonce, with a grace period after the popup reads
 * closed, and with everything torn down on every exit path.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { waitForPopupResult, type PopupHandle } from '../waitForPopupResult';
import { OAUTH_BROADCAST_CHANNEL, OAUTH_STORAGE_PREFIX } from '../oauthChannel';
import { FakeBroadcastChannel, installFakeBroadcastChannel } from '../../__tests__/helpers/fakeBroadcastChannel';

const ORIGIN = window.location.origin;
const NONCE = 'nonce-123';
const KEY = `${OAUTH_STORAGE_PREFIX}${NONCE}`;

class FakePopup implements PopupHandle {
  closed = false;
  close = vi.fn(() => { this.closed = true; });
}

/** A message event from `source` (the popup, unless a test says otherwise). */
function messageFrom(source: unknown, data: unknown, origin = ORIGIN) {
  window.dispatchEvent(Object.assign(new Event('message'), { data, origin, source }) as MessageEvent);
}

function start(overrides: Partial<Parameters<typeof waitForPopupResult>[0]> = {}) {
  const popup = new FakePopup();
  const onTokens = vi.fn(async () => {});
  const onCode = vi.fn(async () => {});
  const onCookieSession = vi.fn(async () => {});
  const promise = waitForPopupResult({
    popup,
    expectedOrigin: ORIGIN,
    messageType: 'oauth-tokens',
    nonce: NONCE,
    onTokens,
    onCode,
    onCookieSession,
    ...overrides,
  });
  return { popup, onTokens, onCode, onCookieSession, promise };
}

function storageEvent(key: string, newValue: string | null) {
  window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
}

function stored(data: Record<string, unknown>, expiresInMs = 60_000) {
  return JSON.stringify({ type: 'oauth-tokens', nonce: NONCE, ...data, expiresAt: Date.now() + expiresInMs });
}

describe('waitForPopupResult multi-channel delivery', () => {
  let removeSpy: { mockRestore: () => void; mock: { calls: unknown[][] } };

  beforeEach(() => {
    vi.useFakeTimers();
    installFakeBroadcastChannel();
    localStorage.clear();
    removeSpy = vi.spyOn(window, 'removeEventListener');
    // jsdom reports no focus by default; a real close hands focus back.
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  async function expectFullyCleanedUp() {
    // Flush jsdom's own zero-delay storage task and the delayed second
    // removal of the localStorage entry, so only leaked timers are counted.
    await vi.advanceTimersByTimeAsync(1500);
    const removed = removeSpy.mock.calls.map((c: any[]) => c[0]);
    expect(removed).toContain('message');
    expect(removed).toContain('storage');
    expect(FakeBroadcastChannel.openCount(OAUTH_BROADCAST_CHANNEL)).toBe(0);
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  }

  it('resolves via BroadcastChannel when the opener is null (COOP) and the popup already reads closed', async () => {
    const { popup, onTokens, promise } = start();
    // COOP severed the relationship: the opener sees the popup as closed
    // while it is still on the provider's page.
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(500);

    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, {
      type: 'oauth-tokens', nonce: NONCE, access_token: 'a', refresh_token: 'r',
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(await promise).toEqual({ success: true });
    expect(onTokens).toHaveBeenCalledWith({ access_token: 'a', refresh_token: 'r' });
    await expectFullyCleanedUp();
  });

  it('resolves via a localStorage storage event', async () => {
    const { onCode, promise } = start();
    localStorage.setItem(KEY, stored({ oauth_code: 'c1' }));
    storageEvent(KEY, localStorage.getItem(KEY));
    await vi.advanceTimersByTimeAsync(0);

    expect(await promise).toEqual({ success: true });
    expect(onCode).toHaveBeenCalledWith('c1');
    await expectFullyCleanedUp();
  });

  it('resolves via the poll-tick localStorage read when no storage event fires', async () => {
    const { onTokens, promise } = start();
    // Written without dispatching a storage event (same-tab writes never
    // fire one; some browsers drop them).
    localStorage.setItem(KEY, stored({ access_token: 'a', refresh_token: 'r' }));
    await vi.advanceTimersByTimeAsync(500);

    expect(await promise).toEqual({ success: true });
    expect(onTokens).toHaveBeenCalledTimes(1);
    await expectFullyCleanedUp();
  });

  it('picks up a result that was written before it started listening', async () => {
    localStorage.setItem(KEY, stored({ access_token: 'a', refresh_token: 'r' }));
    const { onTokens, promise } = start();
    expect(await promise).toEqual({ success: true });
    expect(onTokens).toHaveBeenCalledTimes(1);
  });

  it('ignores payloads carrying a different nonce on every channel', async () => {
    const { popup, onTokens, promise } = start({ timeoutMs: 3000 });
    const wrong = { type: 'oauth-tokens', nonce: 'other', access_token: 'x', refresh_token: 'y' };

    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, wrong);
    messageFrom(popup, wrong);
    const otherKey = `${OAUTH_STORAGE_PREFIX}other`;
    localStorage.setItem(otherKey, JSON.stringify({ ...wrong, expiresAt: Date.now() + 60_000 }));
    storageEvent(otherKey, localStorage.getItem(otherKey));
    // A nonce-less payload is never trusted on the shared channels.
    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, { type: 'oauth-tokens', access_token: 'x', refresh_token: 'y' });

    await vi.advanceTimersByTimeAsync(3000);
    expect(await promise).toEqual({ success: false, error: 'popup_timeout' });
    expect(onTokens).not.toHaveBeenCalled();
  });

  it('ignores an expired localStorage entry', async () => {
    localStorage.setItem(KEY, stored({ access_token: 'a', refresh_token: 'r' }, -1));
    const { onTokens, popup, promise } = start({ closedGraceMs: 100 });
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(600);
    expect(await promise).toEqual({ success: false, error: 'popup_closed' });
    expect(onTokens).not.toHaveBeenCalled();
  });

  it('still accepts a legacy nonce-less postMessage from an old hand-written callback page', async () => {
    const { popup, onTokens, promise } = start();
    messageFrom(popup, { type: 'oauth-tokens', access_token: 'a', refresh_token: 'r' });
    expect(await promise).toEqual({ success: true });
    expect(onTokens).toHaveBeenCalledTimes(1);
  });

  it('rejects legacy nonce-less messages when allowLegacyMessages is false', async () => {
    const { popup, onTokens, promise } = start({ allowLegacyMessages: false, timeoutMs: 1000 });
    messageFrom(popup, { type: 'oauth-tokens', access_token: 'a', refresh_token: 'r' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await promise).toEqual({ success: false, error: 'popup_timeout' });
    expect(onTokens).not.toHaveBeenCalled();
  });

  it('waits out the closed-popup grace period, then resolves popup_closed and cleans up', async () => {
    const { popup, promise } = start({ closedGraceMs: 2000 });
    let settled = false;
    promise.then(() => { settled = true; });

    popup.closed = true;
    await vi.advanceTimersByTimeAsync(500); // poll notices
    await vi.advanceTimersByTimeAsync(1900); // still inside grace
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(200);
    expect(await promise).toEqual({ success: false, error: 'popup_closed' });
    await expectFullyCleanedUp();
  });

  it('does not give up while the opener lacks focus (COOP-severed popup still in front), then completes', async () => {
    (document.hasFocus as any).mockReturnValue(false);
    const { popup, onCode, promise } = start({ closedGraceMs: 500, timeoutMs: 60_000 });
    let settled = false;
    promise.then(() => { settled = true; });

    popup.closed = true; // severed, but the user is still on the provider's page
    await vi.advanceTimersByTimeAsync(20_000);
    expect(settled).toBe(false);

    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, { type: 'oauth-tokens', nonce: NONCE, oauth_code: 'late' });
    await vi.advanceTimersByTimeAsync(0);
    expect(await promise).toEqual({ success: true });
    expect(onCode).toHaveBeenCalledWith('late');
  });

  it('starts the grace countdown once focus returns to the opener', async () => {
    (document.hasFocus as any).mockReturnValue(false);
    const { popup, promise } = start({ closedGraceMs: 500, timeoutMs: 60_000 });
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(5000);
    (document.hasFocus as any).mockReturnValue(true); // user closed the popup
    await vi.advanceTimersByTimeAsync(1000);
    expect(await promise).toEqual({ success: false, error: 'popup_closed' });
  });

  it('a result arriving during the grace period wins over popup_closed', async () => {
    const { popup, onTokens, promise } = start({ closedGraceMs: 2000 });
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(1000);
    localStorage.setItem(KEY, stored({ access_token: 'a', refresh_token: 'r' }));
    await vi.advanceTimersByTimeAsync(500);
    expect(await promise).toEqual({ success: true });
    expect(onTokens).toHaveBeenCalledTimes(1);
    await expectFullyCleanedUp();
  });

  it('cleans up on the timeout path too', async () => {
    const { popup, promise } = start({ timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await promise).toEqual({ success: false, error: 'popup_timeout' });
    expect(popup.close).toHaveBeenCalledTimes(1);
    await expectFullyCleanedUp();
  });

  it('cleans up on the error path and reports the provider error', async () => {
    const { onTokens, promise } = start();
    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, { type: 'oauth-tokens', nonce: NONCE, error: 'access_denied' });
    await vi.advanceTimersByTimeAsync(0);
    expect(await promise).toEqual({ success: false, error: 'access_denied' });
    expect(onTokens).not.toHaveBeenCalled();
    await expectFullyCleanedUp();
  });

  it('claims once even if the same result arrives on all three channels', async () => {
    const { popup, onTokens, promise } = start();
    const data = { type: 'oauth-tokens', nonce: NONCE, access_token: 'a', refresh_token: 'r' };
    messageFrom(popup, data);
    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, data);
    localStorage.setItem(KEY, stored({ access_token: 'a', refresh_token: 'r' }));
    storageEvent(KEY, localStorage.getItem(KEY));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await promise).toEqual({ success: true });
    expect(onTokens).toHaveBeenCalledTimes(1);
  });

  it('routes a cookie-only result to onCookieSession', async () => {
    const { onCookieSession, promise } = start();
    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, { type: 'oauth-tokens', nonce: NONCE, session: 'cookie' });
    await vi.advanceTimersByTimeAsync(0);
    expect(await promise).toEqual({ success: true });
    expect(onCookieSession).toHaveBeenCalledTimes(1);
  });

  it('reports a failing onCode exchange as a failure', async () => {
    const { promise } = start({ onCode: vi.fn(async () => { throw new Error('Request failed (400): invalid_or_expired_code'); }) });
    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, { type: 'oauth-tokens', nonce: NONCE, oauth_code: 'c' });
    await vi.advanceTimersByTimeAsync(0);
    expect(await promise).toEqual({ success: false, error: 'Request failed (400): invalid_or_expired_code' });
  });

  it('works without BroadcastChannel or localStorage (Safari private mode, React Native)', async () => {
    delete (globalThis as any).BroadcastChannel;
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('SecurityError'); });
    try {
      const { popup, onTokens, promise } = start();
      messageFrom(popup, { type: 'oauth-tokens', nonce: NONCE, access_token: 'a', refresh_token: 'r' });
      expect(await promise).toEqual({ success: true });
      expect(onTokens).toHaveBeenCalledTimes(1);
    } finally {
      getItem.mockRestore();
    }
  });
  it('ignores postMessage results that do not come from the popup window, nonce or not', async () => {
    const { onTokens, promise } = start({ timeoutMs: 1000 });
    const otherWindow = {};
    // Right origin, right nonce, wrong sender (another same-origin frame).
    messageFrom(otherWindow, { type: 'oauth-tokens', nonce: NONCE, access_token: 'x', refresh_token: 'y' });
    // Legacy nonce-less shape from a wrong sender.
    messageFrom(otherWindow, { type: 'oauth-tokens', access_token: 'x', refresh_token: 'y' });
    // No source at all (e.g. a synthetic event).
    messageFrom(null, { type: 'oauth-tokens', access_token: 'x', refresh_token: 'y' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await promise).toEqual({ success: false, error: 'popup_timeout' });
    expect(onTokens).not.toHaveBeenCalled();
  });

  it('rejects a legacy nonce-less message from the popup when the origin differs', async () => {
    const { popup, onTokens, promise } = start({ timeoutMs: 1000 });
    messageFrom(popup, { type: 'oauth-tokens', access_token: 'x', refresh_token: 'y' }, 'https://evil.example');
    await vi.advanceTimersByTimeAsync(1000);
    expect(await promise).toEqual({ success: false, error: 'popup_timeout' });
    expect(onTokens).not.toHaveBeenCalled();
  });

  it('resolves mfaRequired with the ticket when the popup reports an MFA challenge', async () => {
    const onMfa = vi.fn(async () => {});
    const { onTokens, promise } = start({ onMfa });
    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, { type: 'oauth-tokens', nonce: NONCE, mfa_required: true, mfa_ticket: 'T1' });
    await vi.advanceTimersByTimeAsync(0);
    expect(await promise).toEqual({ success: false, mfaRequired: true, mfaTicket: 'T1' });
    expect(onMfa).toHaveBeenCalledWith('T1');
    expect(onTokens).not.toHaveBeenCalled();
    await expectFullyCleanedUp();
  });

  it('lets a handler override the result (e.g. MFA found in the code exchange)', async () => {
    const onCode = vi.fn(async () => ({ success: false, mfaRequired: true, mfaTicket: 'T2' }));
    const { promise } = start({ onCode });
    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, { type: 'oauth-tokens', nonce: NONCE, oauth_code: 'c' });
    await vi.advanceTimersByTimeAsync(0);
    expect(await promise).toEqual({ success: false, mfaRequired: true, mfaTicket: 'T2' });
  });

  it('stops waiting and cleans up when its AbortSignal fires', async () => {
    const controller = new AbortController();
    const { popup, onTokens, promise } = start({ signal: controller.signal });
    controller.abort('popup_superseded');
    expect(await promise).toEqual({ success: false, error: 'popup_superseded' });
    // A late result for the cancelled attempt is ignored.
    messageFrom(popup, { type: 'oauth-tokens', nonce: NONCE, access_token: 'a', refresh_token: 'r' });
    expect(onTokens).not.toHaveBeenCalled();
    await expectFullyCleanedUp();
  });

  it('removes the stored result again shortly after claiming, in case the popup write landed late', async () => {
    const { promise } = start();
    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, { type: 'oauth-tokens', nonce: NONCE, oauth_code: 'c' });
    await vi.advanceTimersByTimeAsync(0);
    await promise;
    // The popup's localStorage write lands after the opener already cleaned up.
    localStorage.setItem(KEY, stored({ oauth_code: 'c' }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('clamps a huge timeoutMs instead of firing immediately (setTimeout overflow)', async () => {
    const { promise } = start({ timeoutMs: 30 * 24 * 60 * 60 * 1000 });
    let settled = false;
    promise.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(settled).toBe(false);
  });
});
