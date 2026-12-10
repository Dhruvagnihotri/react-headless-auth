// @vitest-environment jsdom
/**
 * AuthClient regressions: single-use OAuth code exchange, refresh failure
 * classification (transient failures must not wipe tokens), logout racing
 * an in-flight refresh, and cross-tab refresh waiting.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AuthClient } from '../AuthClient';
import { TokenStorage, LocalStorageAdapter } from '../TokenStorage';
import { __resetOAuthGlobalStateForTests } from '../oauthChannel';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function makeClient(strategy: 'cookie-first' | 'localStorage-only' = 'localStorage-only') {
  const storage = new TokenStorage(strategy, new LocalStorageAdapter());
  const client = new AuthClient({ apiBaseUrl: 'https://api.example.com' }, storage);
  return { client, storage };
}

describe('AuthClient.exchangeOAuthCode', () => {
  beforeEach(() => {
    __resetOAuthGlobalStateForTests();
    localStorage.clear();
  });

  it('POSTs the code to /oauth/exchange exactly once for duplicate calls (StrictMode double effect)', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ access_token: 'a', refresh_token: 'r', user: { id: 1 } }));
    globalThis.fetch = fetchMock as any;
    const { client } = makeClient();
    const { client: second } = makeClient(); // e.g. a remounted provider

    const [r1, r2, r3] = await Promise.all([
      client.exchangeOAuthCode('one-time'),
      client.exchangeOAuthCode('one-time'),
      second.exchangeOAuthCode('one-time'),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as any[];
    expect(url).toBe('https://api.example.com/api/auth/oauth/exchange');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ code: 'one-time' });
    expect(init.credentials).toBe('include');
    expect(r1).toEqual(r2);
    expect(r1).toEqual(r3);
  });

  it('surfaces invalid_or_expired_code', async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({ error: 'invalid_or_expired_code' }, 400)) as any;
    const { client } = makeClient();
    await expect(client.exchangeOAuthCode('stale')).rejects.toThrow(/invalid_or_expired_code/);
  });

  it('getOAuthProviders hits /oauth/providers', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ providers: { google: true, microsoft: false }, enabled: ['google'] }));
    globalThis.fetch = fetchMock as any;
    const { client } = makeClient();
    expect(await client.getOAuthProviders()).toEqual({ providers: { google: true, microsoft: false }, enabled: ['google'] });
    expect((fetchMock.mock.calls[0] as any[])[0]).toBe('https://api.example.com/api/auth/oauth/providers');
  });
});

describe('AuthClient refresh failure handling', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('keeps stored tokens when the refresh request fails at the network level', async () => {
    const { client, storage } = makeClient();
    await storage.setTokens('old-access', 'old-refresh');
    globalThis.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); }) as any;

    expect(await client.refreshToken()).toBe(false);
    expect(client.getLastRefreshFailure()).toBe('network');
    expect(await storage.getRefreshToken()).toBe('old-refresh');
  });

  it('keeps stored tokens on a 5xx from the refresh endpoint', async () => {
    const { client, storage } = makeClient();
    await storage.setTokens('old-access', 'old-refresh');
    globalThis.fetch = vi.fn(async () => jsonResponse({ error: 'boom' }, 503)) as any;

    expect(await client.refreshToken()).toBe(false);
    expect(client.getLastRefreshFailure()).toBe('server');
    expect(await storage.getRefreshToken()).toBe('old-refresh');
  });

  it('clears stored tokens when the refresh token is rejected (401)', async () => {
    const { client, storage } = makeClient();
    await storage.setTokens('old-access', 'old-refresh');
    globalThis.fetch = vi.fn(async () => jsonResponse({ msg: 'Token has been revoked' }, 401)) as any;

    expect(await client.refreshToken()).toBe(false);
    expect(client.getLastRefreshFailure()).toBe('rejected');
    expect(await storage.getRefreshToken()).toBeNull();
  });

  it('shares one in-flight refresh between concurrent callers', async () => {
    const { client, storage } = makeClient();
    await storage.setTokens('old-access', 'old-refresh');
    let release!: () => void;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => {
      release = () => resolve(jsonResponse({ access_token: 'new-a', refresh_token: 'new-r' }));
    }));
    globalThis.fetch = fetchMock as any;

    const calls = Promise.all([client.refreshToken(), client.refreshToken(), client.refreshToken()]);
    await new Promise((r) => setTimeout(r, 0));
    release();
    expect(await calls).toEqual([true, true, true]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    client.clearRefreshSchedule();
  });

  it('discards a refresh that completes after logout instead of writing tokens back', async () => {
    const { client, storage } = makeClient();
    await storage.setTokens('old-access', 'old-refresh');
    let release!: () => void;
    globalThis.fetch = vi.fn(() => new Promise<Response>((resolve) => {
      release = () => resolve(jsonResponse({ access_token: 'resurrected-a', refresh_token: 'resurrected-r' }));
    })) as any;

    const refreshing = client.refreshToken();
    await new Promise((r) => setTimeout(r, 0));

    // User logs out while the refresh is still on the wire.
    await client.cleanup();
    await storage.clearTokens();

    release();
    expect(await refreshing).toBe(false);
    expect(client.getLastRefreshFailure()).toBe('superseded');
    expect(await storage.getAccessToken()).toBeNull();
    expect(await storage.getRefreshToken()).toBeNull();
    // ...and the cross-tab lock is not left behind.
    expect(localStorage.getItem('__auth_refresh_lock__')).toBeNull();
  });

  it('does not wait the full lock TTL when another tab released its lock without a storage event', async () => {
    const { client, storage } = makeClient();
    await storage.setTokens('shared-a', 'shared-r');
    localStorage.setItem('__auth_refresh_lock__', JSON.stringify({ id: 'other-tab', ts: Date.now() }));
    globalThis.fetch = vi.fn() as any;

    const started = Date.now();
    const waiting = client.refreshToken();
    // Other tab finishes (stores its rotated token); same-window removal
    // fires no storage event here.
    setTimeout(() => {
      localStorage.setItem('auth_access_token', 'rotated-a');
      localStorage.removeItem('__auth_refresh_lock__');
    }, 50);

    expect(await waiting).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    client.clearRefreshSchedule();
  });
});

describe('AuthClient cross-tab wait keeps proactive refresh alive', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reschedules from the token the other tab stored', async () => {
    vi.useFakeTimers();
    localStorage.clear();
    const { client, storage } = makeClient();
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const freshToken = `${b64({ alg: 'none' })}.${b64({ iat: now, exp: now + 900 })}.sig`;
    await storage.setTokens('old-token', 'r');
    localStorage.setItem('__auth_refresh_lock__', JSON.stringify({ id: 'other-tab', ts: Date.now() }));

    const waiting = client.refreshToken();
    await vi.advanceTimersByTimeAsync(0);
    // The other tab stores its fresh token, then releases the lock.
    await storage.setTokens(freshToken, 'r2');
    localStorage.removeItem('__auth_refresh_lock__');
    await vi.advanceTimersByTimeAsync(250);
    expect(await waiting).toBe(true);

    // A proactive refresh timer exists again for the shared token.
    expect((client as any).refreshTimeoutId).not.toBeNull();
    client.clearRefreshSchedule();
  });
});
