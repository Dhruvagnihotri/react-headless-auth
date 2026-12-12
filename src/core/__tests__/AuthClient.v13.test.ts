// @vitest-environment jsdom
/**
 * 1.3.0 contract with flask-headless-auth 0.3.0: typed errors (C1),
 * expiry-driven proactive refresh in every delivery mode (C2), the MFA
 * ticket flow (C3), plus timer overflow, dispose(), verified cross-tab
 * waits, logging and namespacing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AuthClient, MAX_TIMEOUT_MS } from '../AuthClient';
import { TokenStorage, LocalStorageAdapter } from '../TokenStorage';
import { AuthError, isAuthError } from '../errors';
import { __resetOAuthGlobalStateForTests } from '../oauthChannel';

const API = 'https://api.example.com/api/auth';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function b64(o: unknown) {
  return Buffer.from(JSON.stringify(o)).toString('base64url');
}

function jwt(claims: Record<string, number>) {
  return `${b64({ alg: 'none' })}.${b64(claims)}.sig`;
}

function makeClient(config: Record<string, unknown> = {}, strategy: 'cookie-first' | 'localStorage-only' = 'cookie-first') {
  const namespace = config.storageNamespace as string | undefined;
  const storage = new TokenStorage(strategy, undefined, { namespace });
  const client = new AuthClient({ apiBaseUrl: 'https://api.example.com', ...config }, storage);
  return { client, storage };
}

type Route = (init: RequestInit) => Response | Promise<Response>;
let routes: Record<string, Route>;
let calls: Array<{ path: string; init: RequestInit }>;

function installFetch() {
  calls = [];
  globalThis.fetch = vi.fn(async (input: any, init: RequestInit = {}) => {
    const url = String(input);
    const path = url.startsWith(API) ? url.slice(API.length) : url;
    calls.push({ path, init });
    const route = routes[path];
    return route ? route(init) : json({ error: 'not found' }, 404);
  }) as any;
}

const refreshCalls = () => calls.filter((c) => c.path === '/token/refresh').length;

beforeEach(() => {
  __resetOAuthGlobalStateForTests();
  localStorage.clear();
  routes = {};
  installFetch();
});

afterEach(() => {
  // Restore spies first: a setTimeout spy taken under fake timers would
  // otherwise restore the fake one.
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('AuthError (C1)', () => {
  it('prefers message, then msg, then error for the text; code, then error_code, then a code-like error', () => {
    const a = AuthError.fromResponse(401, { error: 'invalid_credentials', code: 'invalid_credentials', message: 'Wrong email or password' });
    expect(a).toBeInstanceOf(AuthError);
    expect(a).toBeInstanceOf(Error);
    expect(a.message).toBe('Wrong email or password');
    expect(a.code).toBe('invalid_credentials');
    expect(a.status).toBe(401);

    const b = AuthError.fromResponse(501, { error: 'MFA delivery not configured. Register a send_mfa_code hook.', error_code: 'MFA_NOT_CONFIGURED' });
    expect(b.message).toBe('MFA delivery not configured. Register a send_mfa_code hook.');
    expect(b.code).toBe('MFA_NOT_CONFIGURED');

    const c = AuthError.fromResponse(400, { error: 'invalid_or_expired_code' });
    expect(c.message).toBe('invalid_or_expired_code');
    expect(c.code).toBe('invalid_or_expired_code');

    const d = AuthError.fromResponse(422, { msg: 'Signature verification failed' });
    expect(d.message).toBe('Signature verification failed');
    expect(d.code).toBeNull();

    const e = AuthError.fromResponse(500, 'not json');
    expect(e.message).toBe('Request failed (500)');
    expect(e.details).toBe('not json');
  });

  it('is what AuthClient throws, with status and code', async () => {
    routes['/login'] = () => json({ error: 'invalid_credentials', code: 'invalid_credentials', message: 'Wrong email or password' }, 401);
    const { client } = makeClient();
    const error = await client.login('a@b.c', 'pw').catch((e) => e);
    expect(isAuthError(error)).toBe(true);
    expect(error.status).toBe(401);
    expect(error.code).toBe('invalid_credentials');
    expect(error.message).toBe('Wrong email or password');
  });
});

describe('verifyMfa (C3)', () => {
  it('sends the code as `token` with the ticket', async () => {
    routes['/verify-mfa'] = () => json({ user: { id: 1 }, expires_in: 900 });
    const { client } = makeClient();
    await client.verifyMfa({ token: '123456', mfaTicket: 'TKT' });
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ token: '123456', mfa_ticket: 'TKT' });
  });

  it('keeps the 1.2.x (email, code) form, now sending `token` instead of the rejected `mfa_token`', async () => {
    routes['/verify-mfa'] = () => json({ access_token: 'a', refresh_token: 'r' });
    const { client } = makeClient();
    await client.verifyMfa('u@example.com', '654321');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ token: '654321', email: 'u@example.com' });
  });
});

describe('proactive refresh scheduling (C2, #5)', () => {
  it('schedules from expires_in when no token is readable (cookie mode) and keeps the chain going', async () => {
    vi.useFakeTimers();
    routes['/token/refresh'] = () => json({ expires_in: 900, access_token_expires_at: Math.floor(Date.now() / 1000) + 900 });
    const { client } = makeClient();
    client.scheduleRefreshFromResponse({ user: { id: 1 } as any, expires_in: 900 });

    await vi.advanceTimersByTimeAsync(599_000);
    expect(refreshCalls()).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refreshCalls()).toBe(1);
    // The refresh response had no token in the body; before 1.3.0 this
    // scheduled nothing and proactive refresh died here.
    await vi.advanceTimersByTimeAsync(600_000);
    expect(refreshCalls()).toBe(2);
    client.dispose();
  });

  it('falls back to access_token_expires_at, then to tokenRefreshInterval (old servers)', async () => {
    vi.useFakeTimers();
    routes['/token/refresh'] = () => json({});
    const { client } = makeClient({ tokenRefreshInterval: 20 * 60_000 });
    client.scheduleRefreshFromResponse({ access_token_expires_at: Math.floor(Date.now() / 1000) + 1800 });
    await vi.advanceTimersByTimeAsync(25 * 60_000 - 1_000);
    expect(refreshCalls()).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refreshCalls()).toBe(1);
    // That refresh response carried nothing: tokenRefreshInterval (20 min).
    await vi.advanceTimersByTimeAsync(20 * 60_000 - 1_000);
    expect(refreshCalls()).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refreshCalls()).toBe(2);
    client.dispose();
  });

  it('ensureRefreshScheduled arms the fallback interval for an existing cookie session, once', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const { client } = makeClient({ tokenRefreshInterval: 30 * 60_000 });
    await client.ensureRefreshScheduled();
    expect(client.hasRefreshScheduled()).toBe(true);
    const armed = setTimeoutSpy.mock.calls.length;
    await client.ensureRefreshScheduled();
    expect(setTimeoutSpy.mock.calls.length).toBe(armed);
    expect(setTimeoutSpy.mock.calls.at(-1)?.[1]).toBe(30 * 60_000);
    client.dispose();
  });

  it('clamps delays above setTimeout\'s 24.8-day maximum instead of firing after 1 ms in a loop', async () => {
    routes['/token/refresh'] = () => json({ expires_in: 60 * 86400 });
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    const { client } = makeClient();
    const now = Math.floor(Date.now() / 1000);
    client.initializeRefreshSchedule(jwt({ iat: now, exp: now + 60 * 86400 }));
    client.scheduleRefreshFromResponse({ expires_in: 90 * 86400 });
    client.scheduleRefreshFromResponse({ access_token_expires_at: now + 365 * 86400 });
    for (const call of setTimeoutSpy.mock.calls) expect(call[1]).toBeLessThanOrEqual(MAX_TIMEOUT_MS);
    expect(setTimeoutSpy.mock.calls.at(-1)?.[1]).toBe(MAX_TIMEOUT_MS);
    // An overflowing delay fires after ~1 ms; a clamped one does not.
    await new Promise((r) => setTimeout(r, 30));
    expect(refreshCalls()).toBe(0);
    client.dispose();
  });

  it('dispose(): a refresh in flight at unmount does not re-arm the timer, and stored tokens are kept', async () => {
    let release!: () => void;
    routes['/token/refresh'] = () => new Promise((resolve) => { release = () => resolve(json({ access_token: 'a2', refresh_token: 'r2', expires_in: 900 })); });
    const { client, storage } = makeClient({}, 'localStorage-only');
    await storage.setTokens('a1', 'r1');
    const refreshing = client.refreshToken();
    await new Promise((r) => setTimeout(r, 0));
    client.dispose();
    release();
    expect(await refreshing).toBe(true);
    expect(client.hasRefreshScheduled()).toBe(false);
    // Unlike logout (cleanup), the valid rotated tokens are stored.
    expect(await storage.getRefreshToken()).toBe('r2');

    client.activate();
    client.scheduleRefreshFromResponse({ expires_in: 900 });
    expect(client.hasRefreshScheduled()).toBe(true);
    client.dispose();
  });
});

describe('checkAuthDetailed (#12)', () => {
  it('reports that it already tried a refresh after a 401', async () => {
    routes['/check-auth'] = () => json({ error: 'unauthorized' }, 401);
    routes['/token/refresh'] = () => json({ error: 'unauthorized' }, 401);
    const { client } = makeClient();
    expect(await client.checkAuthDetailed()).toEqual({ authenticated: false, refreshAttempted: true });
    expect(refreshCalls()).toBe(1);
  });

  it('reports no refresh attempt on a network failure', async () => {
    routes['/check-auth'] = () => { throw new TypeError('Failed to fetch'); };
    const { client } = makeClient();
    expect(await client.checkAuthDetailed()).toEqual({ authenticated: false, refreshAttempted: false });
  });
});

describe('cross-tab refresh wait is verified (#12)', () => {
  it('returns false (with the reason) when the other tab published a failed refresh', async () => {
    const { client } = makeClient({}, 'localStorage-only');
    localStorage.setItem('auth_access_token', 'a');
    localStorage.setItem('auth_refresh_token', 'r');
    localStorage.setItem('__auth_refresh_lock__', JSON.stringify({ id: 'other', ts: Date.now() }));
    const waiting = client.refreshToken();
    setTimeout(() => {
      localStorage.setItem('__auth_refresh_result__', JSON.stringify({ id: 'other', at: Date.now(), ok: false, reason: 'rejected' }));
      localStorage.removeItem('__auth_refresh_lock__');
    }, 20);
    expect(await waiting).toBe(false);
    expect(client.getLastRefreshFailure()).toBe('rejected');
    expect(refreshCalls()).toBe(0);
  });

  it('refreshes itself when the other tab left no verifiable outcome (token unchanged, nothing published)', async () => {
    routes['/token/refresh'] = () => json({ access_token: 'a2', refresh_token: 'r2' });
    const { client } = makeClient({}, 'localStorage-only');
    localStorage.setItem('auth_access_token', 'a');
    localStorage.setItem('auth_refresh_token', 'r');
    localStorage.setItem('__auth_refresh_lock__', JSON.stringify({ id: 'crashed', ts: Date.now() }));
    const waiting = client.refreshToken();
    setTimeout(() => localStorage.removeItem('__auth_refresh_lock__'), 20);
    expect(await waiting).toBe(true);
    expect(refreshCalls()).toBe(1);
    expect(localStorage.getItem('auth_access_token')).toBe('a2');
    client.dispose();
  });

  it('the lock holder publishes its outcome for waiting tabs', async () => {
    routes['/token/refresh'] = () => json({ error: 'nope' }, 401);
    const { client } = makeClient();
    expect(await client.refreshToken()).toBe(false);
    const published = JSON.parse(localStorage.getItem('__auth_refresh_result__')!);
    expect(published).toMatchObject({ ok: false, reason: 'rejected' });
    expect(localStorage.getItem('__auth_refresh_lock__')).toBeNull();
  });
});

describe('logging (#12)', () => {
  it('never logs a plaintext password, even at debug level', async () => {
    routes['/login'] = () => json({ user: { id: 1 } });
    const lines: string[] = [];
    const logger = { debug: (...a: unknown[]) => lines.push(JSON.stringify(a)), info: () => {}, warn: () => {}, error: () => {} };
    const { client } = makeClient({ debug: true, logger });
    await client.login('u@example.com', 'hunter2-secret');
    expect(lines.some((l) => l.includes('/login'))).toBe(true);
    expect(lines.join('\n')).not.toContain('hunter2-secret');
    expect(lines.join('\n')).toContain('[redacted]');
  });

  it('honours logLevel: nothing below warn by default, everything with logLevel debug', async () => {
    routes['/login'] = () => json({ user: { id: 1 } });
    const quiet = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    await makeClient({ logger: quiet }).client.login('a@b.c', 'x');
    expect(quiet.debug).not.toHaveBeenCalled();

    const loud = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    await makeClient({ logger: loud, logLevel: 'debug' }).client.login('a@b.c', 'x');
    expect(loud.debug).toHaveBeenCalled();

    const consoleLog = vi.spyOn(console, 'log');
    await makeClient().client.login('a@b.c', 'x');
    expect(consoleLog).not.toHaveBeenCalled();
  });
});

describe('storageNamespace (#12)', () => {
  it('prefixes token, lock and result keys; the default keeps 1.2.x names', async () => {
    routes['/token/refresh'] = () => json({ access_token: 'a2', refresh_token: 'r2' });
    const { client, storage } = makeClient({ storageNamespace: 'app1' }, 'localStorage-only');
    await storage.setTokens('a', 'r');
    expect(localStorage.getItem('app1:auth_access_token')).toBe('a');
    expect(localStorage.getItem('auth_access_token')).toBeNull();
    // Another namespace's lock does not block this one.
    localStorage.setItem('__auth_refresh_lock__', JSON.stringify({ id: 'other', ts: Date.now() }));
    expect(await client.refreshToken()).toBe(true);
    expect(localStorage.getItem('app1:__auth_refresh_result__')).not.toBeNull();
    await storage.clearTokens();
    expect(localStorage.getItem('app1:auth_access_token')).toBeNull();
    client.dispose();
  });

  it('removes namespaced keys even through a custom adapter whose clear() only knows default names', async () => {
    const map = new Map<string, string>();
    const adapter = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
      removeItem: (k: string) => { map.delete(k); },
      clear: () => { map.delete('auth_access_token'); map.delete('auth_refresh_token'); map.delete('auth_cookies_blocked'); },
    };
    const storage = new TokenStorage('localStorage-only', adapter, { namespace: 'ns' });
    await storage.setTokens('a', 'r');
    await storage.clearTokens();
    expect(map.size).toBe(0);
  });
});

describe('OAuth providers as strings (#14)', () => {
  it('builds /login/<provider> for providers other than google/microsoft and honours oauthLogin', () => {
    const { client } = makeClient();
    expect(client.getOAuthUrl('github', 'https://app.example.com/cb')).toBe(
      `${API}/login/github?redirect_uri=${encodeURIComponent('https://app.example.com/cb')}`
    );
    const custom = makeClient({ endpoints: { oauthLogin: '/oauth/{provider}/start' } }).client;
    expect(custom.getOAuthUrl('okta', 'https://x/cb')).toContain(`${API}/oauth/okta/start?`);
    expect(custom.getOAuthUrl('google', 'https://x/cb')).toContain(`${API}/login/google?`);
  });

  it('ignores a redirect_uri smuggled through customParams', () => {
    const { client } = makeClient();
    const url = new URL(client.getOAuthUrl('google', 'https://app.example.com/cb', { redirect_uri: 'https://evil.example', promo: 'X' }));
    expect(url.searchParams.get('redirect_uri')).toBe('https://app.example.com/cb');
    expect(url.searchParams.get('promo')).toBe('X');
  });
});

describe('establishSession (AuthClient without AuthProvider)', () => {
  beforeEach(() => {
    localStorage.clear();
    routes = {};
    installFetch();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stores body tokens in localStorage-only mode, schedules refresh, and authenticates later calls', async () => {
    const now = Math.floor(Date.now() / 1000);
    const access = jwt({ iat: now, exp: now + 900 });
    routes['/login'] = () => json({ access_token: access, refresh_token: 'r1', expires_in: 900 });
    routes['/user/@me'] = (init) =>
      (init.headers as Record<string, string>)?.Authorization === `Bearer ${access}`
        ? json({ user: { id: 1, email: 'a@example.com' } })
        : json({ msg: 'Missing JWT' }, 401);
    const { client, storage } = makeClient({ storageStrategy: 'localStorage-only' }, 'localStorage-only');

    const res = await client.login('a@example.com', 'pw');
    expect(client.hasRefreshScheduled()).toBe(false);
    expect(await client.establishSession(res)).toBe('session');
    expect(await storage.getAccessToken()).toBe(access);
    expect(client.hasRefreshScheduled()).toBe(true);
    expect((await client.getUser({ skipRefresh: true })).email).toBe('a@example.com');
    client.dispose();
  });

  it('reports MFA instead of storing anything', async () => {
    const { client, storage } = makeClient({}, 'localStorage-only');
    expect(await client.establishSession({ mfa_required: true, mfa_ticket: 't' } as any)).toBe('mfa_required');
    expect(await storage.getAccessToken()).toBeNull();
    expect(client.hasRefreshScheduled()).toBe(false);
  });

  it('cookie mode in a browser: stores nothing but still schedules refresh from expires_in', async () => {
    const { client, storage } = makeClient({}, 'cookie-first');
    expect(await client.establishSession({ user: { id: 1 }, expires_in: 900 } as any)).toBe('session');
    expect(await storage.getAccessToken()).toBeNull();
    expect(client.hasRefreshScheduled()).toBe(true);
    client.dispose();
  });

  it('includes customHeaders in _performRefresh requests', async () => {
    routes['/token/refresh'] = () => json({ access_token: 'a2', refresh_token: 'r2' });
    const { client, storage } = makeClient({ customHeaders: { 'X-Tenant': 'acme' } }, 'localStorage-only');
    await storage.setTokens('a1', 'r1');
    expect(await client.refreshToken()).toBe(true);
    expect(refreshCalls()).toBe(1);
    const refreshReq = calls.find((c) => c.path === '/token/refresh')!;
    expect((refreshReq.init.headers as Record<string, string>)['X-Tenant']).toBe('acme');
    client.dispose();
  });
});
