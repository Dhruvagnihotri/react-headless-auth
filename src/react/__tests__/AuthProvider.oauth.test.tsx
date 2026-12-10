// @vitest-environment jsdom
/**
 * AuthProvider integration tests (real React, real AuthClient, fetch
 * mocked at the network boundary).
 */
import React, { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AuthProvider } from '../AuthProvider';
import { useAuth } from '../hooks/useAuth';
import { useUser } from '../hooks/useUser';
import { useRole } from '../hooks/useRole';
import { OAuthCallback } from '../components/OAuthCallback';
import { AuthClient } from '../../core/AuthClient';
import { OAUTH_BROADCAST_CHANNEL, __resetOAuthGlobalStateForTests } from '../../core/oauthChannel';
import type { AuthContextValue } from '../AuthContext';
import { FakeBroadcastChannel, installFakeBroadcastChannel } from '../../__tests__/helpers/fakeBroadcastChannel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const ORIGIN = window.location.origin;
const API = 'https://api.example.com/api/auth';
const USER = { id: 7, email: 'u@example.com', first_name: 'U', last_name: 'Ser', is_verified: true };

type Handler = (init: RequestInit, url: string) => Response | Promise<Response>;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

let routes: Record<string, Handler>;
let calls: Array<{ path: string; href: string; init: RequestInit }>;

function installFetch() {
  calls = [];
  globalThis.fetch = vi.fn(async (input: any, init: RequestInit = {}) => {
    const url = String(input);
    const path = url.startsWith(API) ? url.slice(API.length) : url;
    calls.push({ path, href: window.location.href, init });
    if (calls.length > 50) throw new Error('runaway request loop');
    const handler = routes[path];
    if (!handler) return json({ error: 'not found' }, 404);
    return handler(init, url);
  }) as any;
}

function callsTo(path: string) {
  return calls.filter((c) => c.path === path);
}

let captured: AuthContextValue;
let capturedUser: ReturnType<typeof useUser>;
let capturedRole: ReturnType<typeof useRole>;
function Probe() {
  captured = useAuth();
  capturedUser = useUser();
  capturedRole = useRole();
  return null;
}

let container: HTMLDivElement;
let root: Root;

async function render(ui: React.ReactElement) {
  await act(async () => {
    root.render(ui);
  });
}

async function waitFor(check: () => boolean, label = 'condition') {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
  throw new Error(`timed out waiting for ${label}`);
}

function config(extra: Record<string, unknown> = {}) {
  return { apiBaseUrl: 'https://api.example.com', ...extra };
}

function setUrl(pathAndQuery: string) {
  window.history.replaceState(null, '', pathAndQuery);
}

beforeEach(() => {
  __resetOAuthGlobalStateForTests();
  installFakeBroadcastChannel();
  localStorage.clear();
  sessionStorage.clear();
  setUrl('/');
  Object.defineProperty(window, 'opener', { value: null, configurable: true, writable: true });
  routes = {
    '/check-auth': () => json({ error: 'unauthorized' }, 401),
    '/token/refresh': () => json({ error: 'unauthorized' }, 401),
    '/user/@me': () => json({ error: 'unauthorized' }, 401),
    '/logout': () => json({ message: 'ok' }),
  };
  installFetch();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe('AuthProvider redirect-flow OAuth return', () => {
  it('exchanges ?oauth_code= exactly once under StrictMode and scrubs the URL before any request', async () => {
    setUrl('/?oauth_code=single-use&redirect=%2Fdash');
    routes['/oauth/exchange'] = () => json({ user: USER }); // cookie delivery: no tokens in body
    routes['/user/@me'] = () => json({ user: USER });

    await render(<StrictMode><AuthProvider config={config()}><Probe /></AuthProvider></StrictMode>);
    // Scrubbed synchronously during the first effect pass.
    expect(window.location.href).toBe(`${ORIGIN}/?redirect=%2Fdash`);

    await waitFor(() => !captured.loading && captured.isAuthenticated, 'authenticated');

    expect(callsTo('/oauth/exchange')).toHaveLength(1);
    expect(JSON.parse(String(callsTo('/oauth/exchange')[0].init.body))).toEqual({ code: 'single-use' });
    for (const c of calls) expect(c.href).not.toMatch(/oauth_code/);
    expect(captured.user?.id).toBe(7);
    expect(captured.oauthError).toBeNull();
  });

  it('a remounted provider on the same page load reuses the in-flight exchange', async () => {
    setUrl('/?oauth_code=once');
    let release!: () => void;
    routes['/oauth/exchange'] = () => new Promise((resolve) => { release = () => resolve(json({ user: USER })); });
    routes['/user/@me'] = () => json({ user: USER });

    await render(<AuthProvider key="a" config={config()}><Probe /></AuthProvider>);
    await render(<AuthProvider key="b" config={config()}><Probe /></AuthProvider>);
    release();
    await waitFor(() => !captured.loading && captured.isAuthenticated, 'authenticated');
    expect(callsTo('/oauth/exchange')).toHaveLength(1);
  });

  it('still accepts legacy ?access_token=&refresh_token= and scrubs them', async () => {
    setUrl('/?access_token=AT&refresh_token=RT');
    routes['/user/@me'] = () => json({ user: USER });

    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    expect(window.location.href).toBe(`${ORIGIN}/`);
    await waitFor(() => !captured.loading && captured.isAuthenticated, 'authenticated');
    for (const c of calls) expect(c.href).not.toMatch(/access_token/);
  });

  it('accepts #access_token=&refresh_token= from fragment transport', async () => {
    setUrl('/dashboard#access_token=AT&refresh_token=RT');
    routes['/user/@me'] = () => json({ user: USER });

    await render(<AuthProvider config={config({ storageStrategy: 'localStorage-only' })}><Probe /></AuthProvider>);
    expect(window.location.href).toBe(`${ORIGIN}/dashboard`);
    await waitFor(() => !captured.loading && captured.isAuthenticated, 'authenticated');
    expect(localStorage.getItem('auth_access_token')).toBe('AT');
  });

  it('surfaces ?error= after an OAuth redirect we started, and scrubs it', async () => {
    sessionStorage.setItem('headlesskits_oauth_redirect_started', String(Date.now()));
    setUrl('/?error=access_denied');

    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    expect(window.location.href).toBe(`${ORIGIN}/`);
    await waitFor(() => !captured.loading, 'loaded');
    expect(captured.oauthError).toBe('access_denied');
    expect(captured.isAuthenticated).toBe(false);
    act(() => captured.clearOAuthError());
    expect(captured.oauthError).toBeNull();
  });

  it('leaves an unrelated ?error= alone when no OAuth redirect was started', async () => {
    setUrl('/login?error=session_expired');
    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    await waitFor(() => !captured.loading, 'loaded');
    expect(window.location.href).toBe(`${ORIGIN}/login?error=session_expired`);
    expect(captured.oauthError).toBeNull();
  });

  it('reports a failed code exchange via oauthError', async () => {
    setUrl('/?oauth_code=expired');
    routes['/oauth/exchange'] = () => json({ error: 'invalid_or_expired_code' }, 400);

    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    await waitFor(() => !captured.loading, 'loaded');
    expect(captured.oauthError).toMatch(/invalid_or_expired_code/);
    expect(captured.isAuthenticated).toBe(false);
  });

  it('does not touch a popup callback URL (oauth_nonce present); that is completeOAuthPopup\'s job', async () => {
    setUrl('/auth/oauth-callback?oauth_nonce=n&oauth_code=c');
    routes['/oauth/exchange'] = () => json({ user: USER });
    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    await waitFor(() => !captured.loading, 'loaded');
    expect(callsTo('/oauth/exchange')).toHaveLength(0);
    expect(window.location.href).toContain('oauth_code=c');
  });
});

describe('AuthProvider popup login', () => {
  function mockPopup() {
    const popup = { closed: false, close: vi.fn(), focus: vi.fn() };
    const open = vi.spyOn(window, 'open').mockImplementation(() => popup as any);
    return { popup, open };
  }

  function nonceFromOpenCall(open: { mock: { calls: unknown[][] } }) {
    const authUrl = new URL(String(open.mock.calls[0][0]));
    const callback = new URL(authUrl.searchParams.get('redirect_uri')!);
    expect(callback.pathname).toBe('/auth/oauth-callback');
    return callback.searchParams.get('oauth_nonce')!;
  }

  it('completes over BroadcastChannel with an oauth_code when COOP nulled the opener', async () => {
    routes['/oauth/exchange'] = () => json({ access_token: 'AT', refresh_token: 'RT', user: USER });
    routes['/user/@me'] = () => json({ user: USER });
    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    await waitFor(() => !captured.loading, 'loaded');

    const { popup, open } = mockPopup();
    let result: any;
    const pending = captured.googleLoginPopup(undefined, { promo_code: 'X' }).then((r) => { result = r; });
    const nonce = nonceFromOpenCall(open);
    expect(nonce).toMatch(/^[a-f0-9]{16,}$/);
    expect(new URL(String(open.mock.calls[0][0])).searchParams.get('promo_code')).toBe('X');

    popup.closed = true; // COOP: the opener sees "closed" immediately
    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, { type: 'oauth-tokens', nonce, oauth_code: 'pc' });

    await act(async () => { await pending; });
    expect(result).toEqual({ success: true });
    expect(callsTo('/oauth/exchange')).toHaveLength(1);
    expect(captured.isAuthenticated).toBe(true);
    expect(captured.user?.id).toBe(7);
  });

  it('resolves failure (not success) when the delivered tokens cannot load a user', async () => {
    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    await waitFor(() => !captured.loading, 'loaded');

    const { open } = mockPopup();
    let result: any;
    const pending = captured.googleLoginPopup().then((r) => { result = r; });
    const nonce = nonceFromOpenCall(open);
    window.dispatchEvent(new MessageEvent('message', {
      origin: ORIGIN, data: { type: 'oauth-tokens', nonce, access_token: 'dead', refresh_token: 'dead' },
    }));
    await act(async () => { await pending; });
    expect(result.success).toBe(false);
    expect(captured.isAuthenticated).toBe(false);
  });
});

describe('AuthProvider session lifecycle', () => {
  it('logout clears local state even when the server call fails, and tells other tabs', async () => {
    localStorage.setItem('auth_access_token', 'a');
    localStorage.setItem('auth_refresh_token', 'r');
    routes['/check-auth'] = () => json({ authenticated: true });
    routes['/user/@me'] = () => json({ user: USER });
    routes['/logout'] = () => { throw new TypeError('Failed to fetch'); };

    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    await waitFor(() => !captured.loading && captured.isAuthenticated, 'authenticated');

    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    let result: any;
    await act(async () => { result = await captured.logout(); });

    expect(result.success).toBe(false);
    expect(captured.isAuthenticated).toBe(false);
    expect(captured.user).toBeNull();
    expect(localStorage.getItem('auth_access_token')).toBeNull();
    expect(localStorage.getItem('auth_refresh_token')).toBeNull();
    expect(setItem.mock.calls.some((c) => c[0] === 'headlesskits_auth_logout')).toBe(true);
  });

  it('drops the session when another tab logs out', async () => {
    routes['/check-auth'] = () => json({ authenticated: true });
    routes['/user/@me'] = () => json({ user: USER });
    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    await waitFor(() => captured.isAuthenticated, 'authenticated');

    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'headlesskits_auth_logout', newValue: 'x' }));
    });
    expect(captured.isAuthenticated).toBe(false);
    expect(captured.user).toBeNull();
  });

  it('does not tear down the refresh schedule when the parent re-renders with an inline config literal', async () => {
    routes['/check-auth'] = () => json({ authenticated: true });
    routes['/user/@me'] = () => json({ user: USER });
    const clearSpy = vi.spyOn(AuthClient.prototype, 'clearRefreshSchedule');

    await render(<AuthProvider config={{ apiBaseUrl: 'https://api.example.com' }}><Probe /></AuthProvider>);
    await waitFor(() => captured.isAuthenticated, 'authenticated');
    for (let i = 0; i < 3; i++) {
      await render(<AuthProvider config={{ apiBaseUrl: 'https://api.example.com' }}><Probe /></AuthProvider>);
    }
    expect(clearSpy).not.toHaveBeenCalled();
  });

  it('bounds the refresh-and-retry when /user/@me keeps answering 401 after successful refreshes', async () => {
    localStorage.setItem('auth_access_token', 'a');
    localStorage.setItem('auth_refresh_token', 'r');
    routes['/check-auth'] = () => json({ authenticated: true });
    routes['/token/refresh'] = () => json({ access_token: 'a2', refresh_token: 'r2' });
    routes['/user/@me'] = () => json({ error: 'nope' }, 401);

    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    await waitFor(() => !captured.loading, 'loaded');
    // getUser's own built-in retry (2 calls) plus at most one provider-level
    // refresh-and-retry (2 more). The old code recursed until the stack or
    // the test's runaway guard gave out.
    expect(callsTo('/user/@me').length).toBeLessThanOrEqual(4);
    expect(captured.user).toBeNull();
  });

  it('keeps stored tokens when the mount-time refresh fails at the network level', async () => {
    localStorage.setItem('auth_access_token', 'a');
    localStorage.setItem('auth_refresh_token', 'r');
    routes['/check-auth'] = () => { throw new TypeError('Failed to fetch'); };
    routes['/token/refresh'] = () => { throw new TypeError('Failed to fetch'); };

    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    await waitFor(() => !captured.loading, 'loaded');
    expect(localStorage.getItem('auth_refresh_token')).toBe('r');
  });

  it('useUser().isLoading settles to false for a signed-out visitor', async () => {
    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    await waitFor(() => !captured.loading, 'loaded');
    expect(capturedUser.user).toBeNull();
    expect(capturedUser.isLoading).toBe(false);
  });

  it('useRole falls back to nested role permissions and handles role_id 0', async () => {
    routes['/check-auth'] = () => json({ authenticated: true });
    routes['/user/@me'] = () => json({ user: { ...USER, role_id: 0, role: { id: 0, name: 'viewer', permissions: [{ id: 1, name: 'docs.read' }] } } });
    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    await waitFor(() => captured.user !== null, 'user');
    expect(capturedRole.permissions).toEqual(['docs.read']);
    expect(capturedRole.hasPermission('docs.read')).toBe(true);
    expect(capturedRole.roleId).toBe(0);
  });
});

describe('<OAuthCallback />', () => {
  it('in a popup with a lost opener: scrubs, broadcasts, and does not exchange the code itself', async () => {
    setUrl('/auth/oauth-callback?oauth_nonce=abc&oauth_code=c1');
    vi.spyOn(window, 'close').mockImplementation(() => {});
    routes['/oauth/exchange'] = () => json({ user: USER });

    await render(<AuthProvider config={config()}><OAuthCallback /></AuthProvider>);
    expect(window.location.href).toBe(`${ORIGIN}/auth/oauth-callback`);
    expect(FakeBroadcastChannel.sent[0].data).toEqual({ type: 'oauth-tokens', nonce: 'abc', oauth_code: 'c1' });
    expect(container.querySelector('[data-oauth-status]')?.getAttribute('data-oauth-status')).toBe('delivered');
    await waitFor(() => calls.length > 0, 'provider init');
    expect(callsTo('/oauth/exchange')).toHaveLength(0);
  });

  it('on a full-page redirect: signs in through AuthProvider, then navigates', async () => {
    setUrl('/auth/oauth-callback?access_token=AT&refresh_token=RT');
    routes['/user/@me'] = () => json({ user: USER });
    const navigate = vi.fn();

    await render(
      <AuthProvider config={config()}>
        <Probe />
        <OAuthCallback redirectTo="/welcome" navigate={navigate} />
      </AuthProvider>
    );
    expect(window.location.href).toBe(`${ORIGIN}/auth/oauth-callback`);
    await waitFor(() => navigate.mock.calls.length > 0, 'navigate');
    expect(navigate).toHaveBeenCalledWith('/welcome');
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(captured.isAuthenticated).toBe(true);
  });

  it('shows the provider error and does not navigate', async () => {
    setUrl('/auth/oauth-callback?error=access_denied');
    const navigate = vi.fn();
    await render(<AuthProvider config={config()}><OAuthCallback navigate={navigate} /></AuthProvider>);
    await waitFor(() => container.querySelector('[data-oauth-status="error"]') !== null, 'error state');
    expect(container.textContent).toContain('access_denied');
    expect(navigate).not.toHaveBeenCalled();
  });
});
