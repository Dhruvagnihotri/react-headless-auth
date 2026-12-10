// @vitest-environment jsdom
/**
 * The callback side shipped in the library: completeOAuthPopup() must
 * scrub the URL before delivering anything, deliver over every channel,
 * and hand full-page redirect results to AuthProvider instead.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { completeOAuthPopup } from '../completeOAuthPopup';
import { waitForPopupResult } from '../waitForPopupResult';
import {
  OAUTH_BROADCAST_CHANNEL,
  OAUTH_STORAGE_PREFIX,
  __resetOAuthGlobalStateForTests,
  getOAuthGlobalState,
  rememberOAuthRedirect,
  hasPendingOAuthRedirect,
} from '../oauthChannel';
import { FakeBroadcastChannel, installFakeBroadcastChannel } from '../../__tests__/helpers/fakeBroadcastChannel';

const ORIGIN = window.location.origin;

function setUrl(pathAndQuery: string) {
  window.history.replaceState(null, '', pathAndQuery);
}

function setOpener(opener: any) {
  Object.defineProperty(window, 'opener', { value: opener, configurable: true, writable: true });
}

const TOKEN_PATTERN = /access_token|refresh_token|oauth_code|oauth_nonce|error=/;

describe('completeOAuthPopup', () => {
  let closeSpy: { mockRestore: () => void; mock: { calls: unknown[][] } };

  beforeEach(() => {
    vi.useFakeTimers();
    installFakeBroadcastChannel();
    localStorage.clear();
    sessionStorage.clear();
    __resetOAuthGlobalStateForTests();
    setOpener(null);
    closeSpy = vi.spyOn(window, 'close').mockImplementation(() => {});
  });

  afterEach(() => {
    closeSpy.mockRestore();
    vi.useRealTimers();
    setUrl('/');
  });

  it('scrubs every OAuth param from the URL BEFORE delivering on any channel', () => {
    setUrl('/auth/oauth-callback?oauth_nonce=n1&access_token=AT&refresh_token=RT&keep=1');
    const seenAtDelivery: string[] = [];
    const opener = { postMessage: vi.fn(() => seenAtDelivery.push(window.location.href)) };
    setOpener(opener);
    const origBroadcast = FakeBroadcastChannel.prototype.postMessage;
    const bcSpy = vi.spyOn(FakeBroadcastChannel.prototype, 'postMessage').mockImplementation(function (this: any, data: any) {
      seenAtDelivery.push(window.location.href);
      return origBroadcast.call(this, data);
    });
    const realSetItem = Storage.prototype.setItem;
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      seenAtDelivery.push(window.location.href);
      return realSetItem.call(this, key, value);
    });

    const outcome = completeOAuthPopup();

    expect(window.location.href).toBe(`${ORIGIN}/auth/oauth-callback?keep=1`);
    // opener.postMessage, BroadcastChannel.postMessage, localStorage.setItem
    expect(seenAtDelivery.length).toBe(3);
    for (const href of seenAtDelivery) expect(href).not.toMatch(TOKEN_PATTERN);
    expect(outcome.mode).toBe('popup');
    expect(outcome.delivered).toEqual({ opener: true, broadcast: true, storage: true });
    expect(opener.postMessage).toHaveBeenCalledWith(
      { type: 'oauth-tokens', nonce: 'n1', access_token: 'AT', refresh_token: 'RT' },
      ORIGIN
    );
    bcSpy.mockRestore();
    setItemSpy.mockRestore();
  });

  it('delivers via BroadcastChannel and localStorage when the opener is gone, then closes', async () => {
    setUrl('/auth/oauth-callback?oauth_nonce=n2&oauth_code=CODE');
    const outcome = completeOAuthPopup();

    expect(outcome.mode).toBe('popup');
    expect(outcome.delivered).toEqual({ opener: false, broadcast: true, storage: true });
    expect(FakeBroadcastChannel.sent).toEqual([
      { name: OAUTH_BROADCAST_CHANNEL, data: { type: 'oauth-tokens', nonce: 'n2', oauth_code: 'CODE' } },
    ]);
    const stored = JSON.parse(localStorage.getItem(`${OAUTH_STORAGE_PREFIX}n2`)!);
    expect(stored).toMatchObject({ type: 'oauth-tokens', nonce: 'n2', oauth_code: 'CODE' });
    expect(stored.expiresAt).toBeGreaterThan(Date.now());
    expect(stored.expiresAt).toBeLessThanOrEqual(Date.now() + 60_000);
    // The popup's own channel is closed after posting.
    expect(FakeBroadcastChannel.openCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(100);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('reads tokens from the hash fragment and removes the fragment', () => {
    setUrl('/auth/oauth-callback?oauth_nonce=n3#access_token=AT&refresh_token=RT');
    const outcome = completeOAuthPopup();
    expect(outcome.result).toEqual({ kind: 'tokens', access_token: 'AT', refresh_token: 'RT' });
    expect(window.location.href).toBe(`${ORIGIN}/auth/oauth-callback`);
  });

  it('delivers ?error= (even from the legacy double-? URL shape) and scrubs it', () => {
    setUrl('/auth/oauth-callback?oauth_nonce=n4?error=access_denied');
    const outcome = completeOAuthPopup();
    expect(outcome.nonce).toBe('n4');
    expect(outcome.result).toEqual({ kind: 'error', error: 'access_denied' });
    expect(FakeBroadcastChannel.sent[0].data).toEqual({ type: 'oauth-tokens', nonce: 'n4', error: 'access_denied' });
    expect(window.location.href).toBe(`${ORIGIN}/auth/oauth-callback`);
  });

  it('signals a cookie-only session when only the nonce came back', () => {
    setUrl('/auth/oauth-callback?oauth_nonce=n5');
    const outcome = completeOAuthPopup();
    expect(outcome.mode).toBe('popup');
    expect(FakeBroadcastChannel.sent[0].data).toEqual({ type: 'oauth-tokens', nonce: 'n5', session: 'cookie' });
  });

  it('rejects a nonce-less result (login CSRF shape): scrubs it, delivers nothing, hands nothing to AuthProvider', () => {
    setUrl('/auth/oauth-callback?access_token=AT&refresh_token=RT');
    const opener = { postMessage: vi.fn() };
    setOpener(opener);
    const outcome = completeOAuthPopup();
    expect(outcome.mode).toBe('rejected');
    expect(outcome.result).toEqual({ kind: 'error', error: 'oauth_nonce_missing' });
    expect(outcome.delivered).toEqual({ opener: false, broadcast: false, storage: false });
    expect(opener.postMessage).not.toHaveBeenCalled();
    expect(FakeBroadcastChannel.sent).toEqual([]);
    expect(window.location.href).toBe(`${ORIGIN}/auth/oauth-callback`);
    expect(getOAuthGlobalState().pendingRedirect).toBeNull();
  });

  it('passes a nonce-less provider error to the opener so the popup does not hang', () => {
    setUrl('/auth/oauth-callback?error=oauth_state_invalid');
    const opener = { postMessage: vi.fn() };
    setOpener(opener);
    const outcome = completeOAuthPopup();
    expect(outcome.mode).toBe('rejected');
    expect(opener.postMessage).toHaveBeenCalledWith({ type: 'oauth-tokens', error: 'oauth_state_invalid' }, ORIGIN);
  });

  it('treats a nonce matching a redirect this tab started as redirect mode and hands the result to AuthProvider', () => {
    rememberOAuthRedirect({ nonce: 'rn', at: Date.now(), returnTo: '/dash' });
    setUrl('/auth/oauth-callback?oauth_nonce=rn&access_token=AT&refresh_token=RT');
    // Even with an opener (the app itself was opened from another window).
    setOpener({ postMessage: vi.fn() });
    const outcome = completeOAuthPopup();
    expect(outcome.mode).toBe('redirect');
    expect(outcome.returnTo).toBe('/dash');
    expect(outcome.delivered).toEqual({ opener: false, broadcast: false, storage: false });
    expect(FakeBroadcastChannel.sent).toEqual([]);
    expect(window.location.href).toBe(`${ORIGIN}/auth/oauth-callback`);
    expect(getOAuthGlobalState().pendingRedirect?.result).toEqual({ kind: 'tokens', access_token: 'AT', refresh_token: 'RT' });
    expect(closeSpy).not.toHaveBeenCalled();
    // Single use.
    expect(hasPendingOAuthRedirect()).toBe(false);
  });

  it('surfaces a nonce-less error after a redirect this tab started', () => {
    rememberOAuthRedirect({ nonce: 'rn2', at: Date.now() });
    setUrl('/auth/oauth-callback?error=oauth_state_invalid');
    const outcome = completeOAuthPopup();
    expect(outcome.mode).toBe('redirect');
    expect(outcome.result).toEqual({ kind: 'error', error: 'oauth_state_invalid' });
    expect(hasPendingOAuthRedirect()).toBe(false);
  });

  it('writes localStorage before broadcasting or posting to the opener', () => {
    setUrl('/auth/oauth-callback?oauth_nonce=ord&oauth_code=C');
    const order: string[] = [];
    setOpener({ postMessage: vi.fn(() => order.push('opener')) });
    const origBroadcast = FakeBroadcastChannel.prototype.postMessage;
    const bcSpy = vi.spyOn(FakeBroadcastChannel.prototype, 'postMessage').mockImplementation(function (this: any, data: any) {
      order.push('broadcast');
      return origBroadcast.call(this, data);
    });
    const realSetItem = Storage.prototype.setItem;
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith(OAUTH_STORAGE_PREFIX)) order.push('storage');
      return realSetItem.call(this, key, value);
    });
    completeOAuthPopup();
    expect(order).toEqual(['storage', 'broadcast', 'opener']);
    bcSpy.mockRestore();
    setItemSpy.mockRestore();
  });

  it('delivers an MFA challenge (mfa_required + mfa_ticket) and scrubs it', () => {
    setUrl('/auth/oauth-callback?oauth_nonce=m1&mfa_required=1&mfa_ticket=TK');
    const outcome = completeOAuthPopup();
    expect(outcome.result).toEqual({ kind: 'mfa', ticket: 'TK' });
    expect(FakeBroadcastChannel.sent[0].data).toEqual({ type: 'oauth-tokens', nonce: 'm1', mfa_required: true, mfa_ticket: 'TK' });
    expect(window.location.href).toBe(`${ORIGIN}/auth/oauth-callback`);
  });

  it('is idempotent: a second call (StrictMode) returns the first outcome without re-delivering', () => {
    setUrl('/auth/oauth-callback?oauth_nonce=n6&oauth_code=CODE');
    const first = completeOAuthPopup();
    const second = completeOAuthPopup();
    expect(second).toBe(first);
    expect(FakeBroadcastChannel.sent.length).toBe(1);
  });

  it('returns mode none on a URL without OAuth params', () => {
    setUrl('/auth/oauth-callback');
    expect(completeOAuthPopup().mode).toBe('none');
  });

  it('round trip: popup with a severed opener reaches a waiting opener through the shared channels', async () => {
    const popupHandle = { closed: true, close: vi.fn() };
    const onCode = vi.fn(async () => {});
    const waiting = waitForPopupResult({
      popup: popupHandle,
      expectedOrigin: ORIGIN,
      messageType: 'oauth-tokens',
      nonce: 'rt',
      onTokens: vi.fn(),
      onCode,
    });

    setUrl('/auth/oauth-callback?oauth_nonce=rt&oauth_code=XYZ');
    completeOAuthPopup();
    await vi.advanceTimersByTimeAsync(0);

    expect(await waiting).toEqual({ success: true });
    expect(onCode).toHaveBeenCalledWith('XYZ');
    expect(localStorage.getItem(`${OAUTH_STORAGE_PREFIX}rt`)).toBeNull();
  });
});
