// @vitest-environment jsdom
/**
 * AuthProvider 1.3.0 behaviour: real outcomes from login/signup (#3), the
 * MFA ticket flow (C3), cookie-mode proactive refresh (C2/#4), unmount
 * disposal (#6), popup attempt tracking and redirect fallback (#10/#11),
 * request economy and cross-tab events (#12), generic providers and
 * lifecycle hooks (#14).
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AuthProvider } from '../AuthProvider';
import { useAuth } from '../hooks/useAuth';
import { AuthClient } from '../../core/AuthClient';
import { OAUTH_BROADCAST_CHANNEL, OAUTH_REDIRECT_PENDING_KEY, __resetOAuthGlobalStateForTests } from '../../core/oauthChannel';
import type { AuthContextValue } from '../AuthContext';
import type { HookHandlers } from '../../extensibility/hooks';
import { FakeBroadcastChannel, installFakeBroadcastChannel } from '../../__tests__/helpers/fakeBroadcastChannel';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const ORIGIN = window.location.origin;
const API = 'https://api.example.com/api/auth';
const USER = { id: 7, email: 'u@example.com', first_name: 'U', last_name: 'Ser', is_verified: true };

interface AppUser {
  id: number;
  email: string;
  tenant: string;
}

type Handler = (init: RequestInit) => Response | Promise<Response>;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

let routes: Record<string, Handler>;
let calls: Array<{ path: string; init: RequestInit }>;

function installFetch() {
  calls = [];
  globalThis.fetch = vi.fn(async (input: any, init: RequestInit = {}) => {
    const url = String(input);
    const path = url.startsWith(API) ? url.slice(API.length) : url;
    calls.push({ path, init });
    if (calls.length > 60) throw new Error('runaway request loop');
    const handler = routes[path];
    if (!handler) return json({ error: 'not found' }, 404);
    return handler(init);
  }) as any;
}

const callsTo = (path: string) => calls.filter((c) => c.path === path);
const bearer = (init: RequestInit) => String((init.headers as any)?.Authorization ?? '');

let captured: AuthContextValue;
function Probe() {
  captured = useAuth();
  return null;
}

// Type-level check for #14: useAuth<TUser>() returns a typed user.
let typedUser: AppUser | null = null;
function TypedProbe() {
  const auth = useAuth<AppUser>();
  typedUser = auth.user;
  const tenant: string | undefined = auth.user?.tenant;
  void tenant;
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

function hookSpies() {
  const spies = {
    afterLogin: vi.fn(),
    afterSignup: vi.fn(),
    afterLogout: vi.fn(),
    onLoginError: vi.fn(),
    onLogout: vi.fn(),
    onSessionExpired: vi.fn(),
    onMfaRequired: vi.fn(),
  };
  return spies;
}

async function mountAnonymous(extraConfig: Record<string, unknown> = {}, hooks?: HookHandlers) {
  await render(<AuthProvider config={config(extraConfig)} hooks={hooks}><Probe /></AuthProvider>);
  await waitFor(() => !captured.loading, 'loaded');
}

beforeEach(() => {
  __resetOAuthGlobalStateForTests();
  installFakeBroadcastChannel();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/');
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

describe('login()/signup() report the real outcome (#3, C1)', () => {
  it('fails, and does not fire afterLogin, when the login response yields no usable session', async () => {
    const hooks = hookSpies();
    await mountAnonymous({}, hooks);
    routes['/login'] = () => json({ user: USER }); // "success" body, but cookies never stick
    let result: any;
    await act(async () => { result = await captured.login('u@example.com', 'pw'); });
    expect(result).toMatchObject({ success: false, code: 'session_not_established' });
    expect(captured.isAuthenticated).toBe(false);
    expect(hooks.afterLogin).not.toHaveBeenCalled();
    expect(hooks.onLoginError).toHaveBeenCalledTimes(1);
  });

  it('fires afterLogin with the loaded, transformed user on success', async () => {
    const hooks = { ...hookSpies(), transformUser: vi.fn(async ({ user }: any) => ({ user: { ...user, tag: 'x' } })) };
    await mountAnonymous({}, hooks);
    routes['/login'] = () => json({ user: USER, expires_in: 900 });
    routes['/user/@me'] = () => json({ user: USER });
    let result: any;
    await act(async () => { result = await captured.login('u@example.com', 'pw'); });
    expect(result.success).toBe(true);
    expect(result.user).toMatchObject({ id: 7, tag: 'x' });
    expect(hooks.afterLogin).toHaveBeenCalledTimes(1);
    expect(hooks.afterLogin.mock.calls[0][0].user).toMatchObject({ id: 7, tag: 'x' });
  });

  it('returns the server message, code and status on failure', async () => {
    await mountAnonymous();
    routes['/login'] = () => json({ error: 'invalid_credentials', code: 'invalid_credentials', message: 'Wrong email or password' }, 401);
    let result: any;
    await act(async () => { result = await captured.login('u@example.com', 'bad'); });
    expect(result).toEqual({ success: false, error: 'Wrong email or password', code: 'invalid_credentials', status: 401 });
  });

  it('signup: accountCreated without a session is not success, and afterSignup does not fire', async () => {
    const hooks = hookSpies();
    await mountAnonymous({}, hooks);
    routes['/register'] = () => json({ message: 'Registered' }, 201);
    let result: any;
    await act(async () => { result = await captured.signup({ email: 'n@example.com', password: 'pw' }); });
    expect(result).toMatchObject({ success: false, accountCreated: true, code: 'session_not_established', message: 'Registered' });
    expect(hooks.afterSignup).not.toHaveBeenCalled();
  });
});

describe('MFA (C3)', () => {
  it('login returns mfaRequired + ticket; verifyMfa(code) completes a cookie-mode session', async () => {
    const hooks = hookSpies();
    await mountAnonymous({}, hooks);
    routes['/login'] = () => json({ mfa_required: true, mfa_ticket: 'TKT', message: 'MFA token sent' });
    let result: any;
    await act(async () => { result = await captured.login('u@example.com', 'pw'); });
    expect(result).toEqual({ success: false, mfaRequired: true, mfaTicket: 'TKT', message: 'MFA token sent' });
    expect(captured.mfaPending).toMatchObject({ ticket: 'TKT', source: 'login', email: 'u@example.com' });
    expect(captured.isAuthenticated).toBe(false);
    expect(hooks.afterLogin).not.toHaveBeenCalled();
    expect(hooks.onMfaRequired).toHaveBeenCalledTimes(1);
    // No pointless /user/@me probe for a session that does not exist yet.
    expect(callsTo('/user/@me')).toHaveLength(0);

    const schedule = vi.spyOn(AuthClient.prototype, 'scheduleRefreshFromResponse');
    routes['/verify-mfa'] = () => json({ user: USER, expires_in: 900, access_token_expires_at: 1 }); // cookies only
    routes['/user/@me'] = () => json({ user: USER });
    let verified: any;
    await act(async () => { verified = await captured.verifyMfa('123456'); });
    expect(JSON.parse(String(callsTo('/verify-mfa')[0].init.body))).toEqual({ token: '123456', mfa_ticket: 'TKT', email: 'u@example.com' });
    expect(verified).toMatchObject({ success: true, user: { id: 7 } });
    expect(captured.isAuthenticated).toBe(true);
    expect(captured.mfaPending).toBeNull();
    expect(hooks.afterLogin).toHaveBeenCalledTimes(1);
    expect(schedule).toHaveBeenCalledWith(expect.objectContaining({ expires_in: 900 }));
  });

  it('verifyMfa(code) reports a wrong code without throwing and keeps the challenge', async () => {
    await mountAnonymous();
    routes['/login'] = () => json({ mfa_required: true, mfa_ticket: 'TKT' });
    await act(async () => { await captured.login('u@example.com', 'pw'); });
    routes['/verify-mfa'] = () => json({ error: 'Invalid MFA token', code: 'invalid_mfa_token' }, 400);
    let verified: any;
    await act(async () => { verified = await captured.verifyMfa('000000'); });
    expect(verified).toEqual({ success: false, error: 'Invalid MFA token', code: 'invalid_mfa_token', status: 400 });
    expect(captured.mfaPending?.ticket).toBe('TKT');
    act(() => captured.cancelMfa());
    expect(captured.mfaPending).toBeNull();
  });

  it('keeps the 1.2.x verifyMfa(email, code) form: raw response, throws on failure, completes bearer sessions', async () => {
    await mountAnonymous({ storageStrategy: 'localStorage-only' });
    routes['/verify-mfa'] = () => json({ access_token: 'AT', refresh_token: 'RT' });
    routes['/user/@me'] = (init) => (bearer(init) === 'Bearer AT' ? json({ user: USER }) : json({ error: 'x' }, 401));
    let response: any;
    await act(async () => { response = await captured.verifyMfa('u@example.com', '111111'); });
    expect(response).toEqual({ access_token: 'AT', refresh_token: 'RT' });
    expect(JSON.parse(String(callsTo('/verify-mfa')[0].init.body))).toEqual({ token: '111111', email: 'u@example.com' });
    expect(captured.isAuthenticated).toBe(true);

    routes['/verify-mfa'] = () => json({ error: 'Invalid MFA token' }, 400);
    await act(async () => {
      await expect(captured.verifyMfa('u@example.com', 'bad')).rejects.toMatchObject({ status: 400, message: 'Invalid MFA token' });
    });
  });

  it('a popup OAuth result with an MFA challenge resolves mfaRequired and sets mfaPending', async () => {
    await mountAnonymous();
    const popup: any = { closed: false, close: vi.fn(), focus: vi.fn() };
    const open = vi.spyOn(window, 'open').mockImplementation(() => popup);
    let result: any;
    const pending = captured.googleLoginPopup().then((r) => { result = r; });
    const callback = new URL(new URL(String(open.mock.calls[0][0])).searchParams.get('redirect_uri')!);
    const nonce = callback.searchParams.get('oauth_nonce')!;
    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, { type: 'oauth-tokens', nonce, mfa_required: true, mfa_ticket: 'OT' });
    await act(async () => { await pending; });
    expect(result).toEqual({ success: false, mfaRequired: true, mfaTicket: 'OT' });
    expect(captured.mfaPending).toMatchObject({ ticket: 'OT', source: 'oauth' });
  });

  it('an /oauth/exchange response that asks for MFA resolves mfaRequired', async () => {
    await mountAnonymous();
    routes['/oauth/exchange'] = () => json({ mfa_required: true, mfa_ticket: 'XT' });
    const popup: any = { closed: false, close: vi.fn(), focus: vi.fn() };
    const open = vi.spyOn(window, 'open').mockImplementation(() => popup);
    let result: any;
    const pending = captured.googleLoginPopup().then((r) => { result = r; });
    const nonce = new URL(new URL(String(open.mock.calls[0][0])).searchParams.get('redirect_uri')!).searchParams.get('oauth_nonce')!;
    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, { type: 'oauth-tokens', nonce, oauth_code: 'c' });
    await act(async () => { await pending; });
    expect(result).toEqual({ success: false, mfaRequired: true, mfaTicket: 'XT' });
    expect(captured.mfaPending?.ticket).toBe('XT');
  });
});

describe('proactive refresh and lifecycle (C2/#4, #6)', () => {
  it('cookie mode: an existing session on page load gets a proactive refresh timer', async () => {
    routes['/check-auth'] = () => json({ authenticated: true });
    routes['/user/@me'] = () => json({ user: USER });
    const ensure = vi.spyOn(AuthClient.prototype, 'ensureRefreshScheduled');
    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    await waitFor(() => captured.isAuthenticated && ensure.mock.calls.length > 0, 'scheduled');
    await act(async () => { await ensure.mock.results[0].value; });
    const client = ensure.mock.instances[0] as unknown as AuthClient;
    expect(client.hasRefreshScheduled()).toBe(true);
  });

  it('cookie-mode login schedules refresh from expires_in', async () => {
    await mountAnonymous();
    const schedule = vi.spyOn(AuthClient.prototype, 'scheduleRefreshFromResponse');
    routes['/login'] = () => json({ user: USER, expires_in: 600 });
    routes['/user/@me'] = () => json({ user: USER });
    await act(async () => { await captured.login('u@example.com', 'pw'); });
    expect(schedule).toHaveBeenCalledWith(expect.objectContaining({ expires_in: 600 }));
  });

  it('unmount disposes the client so nothing keeps refreshing for a dead provider', async () => {
    routes['/check-auth'] = () => json({ authenticated: true });
    routes['/user/@me'] = () => json({ user: USER });
    const dispose = vi.spyOn(AuthClient.prototype, 'dispose');
    const ensure = vi.spyOn(AuthClient.prototype, 'ensureRefreshScheduled');
    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    await waitFor(() => ensure.mock.calls.length > 0, 'scheduled');
    const client = ensure.mock.instances[0] as unknown as AuthClient;
    await act(async () => root.render(<div />));
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(client.isActive()).toBe(false);
    expect(client.hasRefreshScheduled()).toBe(false);
  });
});

describe('request economy (#12)', () => {
  it('an anonymous page load makes exactly one /token/refresh call', async () => {
    await mountAnonymous();
    expect(callsTo('/check-auth')).toHaveLength(1);
    expect(callsTo('/token/refresh')).toHaveLength(1);
  });

  it('a body-only bearer login (cookies blocked) does not waste a cookie refresh', async () => {
    await mountAnonymous();
    const before = callsTo('/token/refresh').length;
    routes['/login'] = () => json({ access_token: 'AT', refresh_token: 'RT', user: USER });
    routes['/user/@me'] = (init) => (bearer(init) === 'Bearer AT' ? json({ user: USER }) : json({ error: 'x' }, 401));
    let result: any;
    await act(async () => { result = await captured.login('u@example.com', 'pw'); });
    expect(result.success).toBe(true);
    expect(callsTo('/token/refresh').length).toBe(before);
    expect(localStorage.getItem('auth_access_token')).toBe('AT');
  });
});

describe('cross-tab events and lifecycle hooks (#12, #14)', () => {
  async function mountAuthenticated(hooks?: HookHandlers, extra: Record<string, unknown> = {}) {
    routes['/check-auth'] = () => json({ authenticated: true });
    routes['/user/@me'] = () => json({ user: USER });
    await render(<AuthProvider config={config(extra)} hooks={hooks}><Probe /></AuthProvider>);
    await waitFor(() => captured.isAuthenticated && captured.user !== null, 'authenticated');
  }

  it('a logout in another tab fires afterLogout and onLogout with source "remote"', async () => {
    const hooks = hookSpies();
    await mountAuthenticated(hooks);
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'headlesskits_auth_logout', newValue: 'x' }));
    });
    await waitFor(() => hooks.onLogout.mock.calls.length > 0, 'onLogout');
    expect(captured.isAuthenticated).toBe(false);
    expect(hooks.afterLogout.mock.calls[0][0]).toEqual({ source: 'remote' });
    expect(hooks.onLogout.mock.calls[0][0]).toEqual({ source: 'remote' });
  });

  it('a local logout fires onLogout("local")', async () => {
    const hooks = hookSpies();
    await mountAuthenticated(hooks);
    await act(async () => { await captured.logout(); });
    expect(hooks.afterLogout.mock.calls[0][0]).toEqual({ source: 'local' });
    expect(hooks.onLogout.mock.calls[0][0]).toEqual({ source: 'local' });
  });

  it('a login in another tab makes this tab re-check its session', async () => {
    await mountAnonymous();
    expect(captured.isAuthenticated).toBe(false);
    routes['/check-auth'] = () => json({ authenticated: true });
    routes['/user/@me'] = () => json({ user: USER });
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'headlesskits_auth_login', newValue: 'x' }));
    });
    await waitFor(() => captured.isAuthenticated, 'picked up the other tab\'s login');
  });

  it('login broadcasts to other tabs', async () => {
    await mountAnonymous();
    routes['/login'] = () => json({ user: USER });
    routes['/user/@me'] = () => json({ user: USER });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    await act(async () => { await captured.login('u@example.com', 'pw'); });
    expect(setItem.mock.calls.some((c) => c[0] === 'headlesskits_auth_login')).toBe(true);
  });

  it('storageNamespace prefixes the broadcast keys', async () => {
    const hooks = hookSpies();
    await mountAuthenticated(hooks, { storageNamespace: 'app1' });
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'headlesskits_auth_logout', newValue: 'x' }));
    });
    expect(captured.isAuthenticated).toBe(true);
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'app1:headlesskits_auth_logout', newValue: 'x' }));
    });
    expect(captured.isAuthenticated).toBe(false);
  });

  it('a rejected refresh of a live session fires onSessionExpired and onLogout("expired")', async () => {
    const hooks = hookSpies();
    localStorage.setItem('auth_access_token', 'a');
    localStorage.setItem('auth_refresh_token', 'r');
    await mountAuthenticated(hooks);
    routes['/token/refresh'] = () => json({ error: 'revoked' }, 401);
    await act(async () => { await captured.refreshAccessToken(); });
    expect(captured.isAuthenticated).toBe(false);
    expect(captured.user).toBeNull();
    expect(hooks.onSessionExpired).toHaveBeenCalledTimes(1);
    expect(hooks.onLogout.mock.calls[0][0]).toEqual({ source: 'expired' });
  });
});

describe('OAuth starts (#10, #11, #14, C4)', () => {
  function pendingRedirects() {
    return JSON.parse(sessionStorage.getItem(OAUTH_REDIRECT_PENDING_KEY) ?? '[]');
  }

  it('googleLogin(path) binds a nonce to the redirect and remembers the same-origin returnTo', async () => {
    await mountAnonymous();
    const getUrl = vi.spyOn(AuthClient.prototype, 'getOAuthUrl');
    act(() => captured.googleLogin('/dashboard?tab=2'));
    const [provider, redirectUri] = getUrl.mock.calls[0];
    expect(provider).toBe('google');
    const landing = new URL(redirectUri!);
    expect(landing.origin + landing.pathname).toBe(`${ORIGIN}/`);
    const nonce = landing.searchParams.get('oauth_nonce');
    expect(nonce).toMatch(/^[a-f0-9]{16,}$/);
    expect(landing.searchParams.has('redirect')).toBe(false);
    expect(pendingRedirects()).toEqual([expect.objectContaining({ nonce, provider: 'google', returnTo: '/dashboard?tab=2' })]);
  });

  it('ignores an off-origin returnTo', async () => {
    await mountAnonymous();
    vi.spyOn(AuthClient.prototype, 'getOAuthUrl');
    act(() => captured.googleLogin('https://evil.example/steal'));
    act(() => captured.microsoftLogin('//evil.example'));
    for (const entry of pendingRedirects()) expect(entry.returnTo).toBeNull();
  });

  it('loginWithProvider works with any provider id and passes params', async () => {
    await mountAnonymous();
    const getUrl = vi.spyOn(AuthClient.prototype, 'getOAuthUrl');
    act(() => captured.loginWithProvider('github', { returnTo: '/repos', params: { org: 'acme' } }));
    expect(getUrl.mock.calls[0][0]).toBe('github');
    expect(getUrl.mock.calls[0][2]).toEqual({ org: 'acme' });
    expect(getUrl.mock.results[0].value).toContain(`${API}/login/github?`);
  });

  it('popup blocked: falls back to a redirect that keeps the params and returns to the current page', async () => {
    window.history.replaceState(null, '', '/pricing?plan=pro');
    await mountAnonymous();
    vi.spyOn(window, 'open').mockImplementation(() => null);
    const getUrl = vi.spyOn(AuthClient.prototype, 'getOAuthUrl');
    let result: any;
    await act(async () => { result = await captured.googleLoginPopup(undefined, { promo_code: 'X' }); });
    expect(result).toEqual({ success: false, error: 'popup_blocked' });
    // Second call is the redirect fallback (first built the popup URL).
    const fallback = getUrl.mock.calls[1];
    expect(fallback[2]).toEqual({ promo_code: 'X' });
    expect(new URL(fallback[1]!).searchParams.get('oauth_nonce')).toBeTruthy();
    expect(pendingRedirects()[0].returnTo).toBe('/pricing?plan=pro');
  });

  it('popup blocked with fallbackToRedirect: false does not navigate', async () => {
    await mountAnonymous();
    vi.spyOn(window, 'open').mockImplementation(() => null);
    let result: any;
    await act(async () => { result = await captured.loginWithProviderPopup('google', { fallbackToRedirect: false }); });
    expect(result).toEqual({ success: false, error: 'popup_blocked' });
    expect(pendingRedirects()).toEqual([]);
  });

  it('a second popup login supersedes the first one cleanly', async () => {
    await mountAnonymous();
    routes['/oauth/exchange'] = () => json({ user: USER });
    routes['/user/@me'] = () => json({ user: USER });
    const popup: any = { closed: false, close: vi.fn(), focus: vi.fn() };
    const open = vi.spyOn(window, 'open').mockImplementation(() => popup);
    let first: any;
    let second: any;
    const p1 = captured.googleLoginPopup().then((r) => { first = r; });
    const p2 = captured.microsoftLoginPopup().then((r) => { second = r; });
    await act(async () => { await p1; });
    expect(first).toEqual({ success: false, error: 'popup_superseded' });
    // Both reuse the one named popup window.
    expect(open.mock.calls.map((c) => c[1])).toEqual(['oauth_popup', 'oauth_popup']);
    const nonce2 = new URL(new URL(String(open.mock.calls[1][0])).searchParams.get('redirect_uri')!).searchParams.get('oauth_nonce')!;
    FakeBroadcastChannel.broadcast(OAUTH_BROADCAST_CHANNEL, { type: 'oauth-tokens', nonce: nonce2, oauth_code: 'c2' });
    await act(async () => { await p2; });
    expect(second).toEqual({ success: true });
  });

  it('accepts the legacy nonce-less message from a hand-written callback page (PDFCourt shape) only from the popup', async () => {
    await mountAnonymous({ storageStrategy: 'localStorage-only' });
    routes['/user/@me'] = (init) => (bearer(init) === 'Bearer AT' ? json({ user: USER }) : json({ error: 'x' }, 401));
    const popup: any = { closed: false, close: vi.fn(), focus: vi.fn() };
    vi.spyOn(window, 'open').mockImplementation(() => popup);
    let result: any;
    const pending = captured.googleLoginPopup().then((r) => { result = r; });
    // A different same-origin window tries first: ignored.
    window.dispatchEvent(Object.assign(new Event('message'), {
      origin: ORIGIN, source: {}, data: { type: 'oauth-tokens', access_token: 'EVIL', refresh_token: 'EVIL' },
    }));
    window.dispatchEvent(Object.assign(new Event('message'), {
      origin: ORIGIN, source: popup, data: { type: 'oauth-tokens', access_token: 'AT', refresh_token: 'RT' },
    }));
    await act(async () => { await pending; });
    expect(result).toEqual({ success: true });
    expect(localStorage.getItem('auth_access_token')).toBe('AT');
  });
});

describe('generic user type (#14)', () => {
  it('useAuth<TUser>() and AuthProvider<TUser> carry the app user type', async () => {
    routes['/check-auth'] = () => json({ authenticated: true });
    routes['/user/@me'] = () => json({ user: { id: 1, email: 'a@b.c', tenant: 't1' } });
    const afterLogin = vi.fn((data: { user: AppUser }) => { void data.user.tenant; });
    await render(
      <AuthProvider<AppUser> config={config()} hooks={{ afterLogin }}>
        <TypedProbe />
      </AuthProvider>
    );
    await waitFor(() => typedUser !== null, 'typed user');
    expect(typedUser!.tenant).toBe('t1');
  });
});

describe('flask-headless-auth 0.2.x compatibility (final review)', () => {
  it('a 0.2.x MFA login answer (message only) raises an email-based challenge that verifyMfa(code) completes', async () => {
    const hooks = hookSpies();
    await mountAnonymous({}, hooks);
    // 0.2.12 /login for an mfa_enabled account: no mfa_required, no ticket, no user.
    routes['/login'] = () => json({ message: 'MFA token sent to your registered contact' });
    let result: any;
    await act(async () => { result = await captured.login('u@example.com', 'pw'); });
    expect(result).toMatchObject({ success: false, mfaRequired: true });
    expect(result.code).toBeUndefined();
    expect(captured.mfaPending).toMatchObject({ ticket: null, source: 'login', email: 'u@example.com' });
    expect(hooks.onMfaRequired).toHaveBeenCalledTimes(1);
    expect(hooks.onLoginError).not.toHaveBeenCalled();
    expect(callsTo('/user/@me')).toHaveLength(0);

    // 0.2.12 dual delivery: tokens in the body plus cookies.
    routes['/verify-mfa'] = () => json({ msg: 'Login successful', access_token: 'AT', refresh_token: 'RT' });
    routes['/user/@me'] = () => json({ user: USER });
    let verified: any;
    await act(async () => { verified = await captured.verifyMfa('123456'); });
    expect(JSON.parse(String(callsTo('/verify-mfa')[0].init.body))).toEqual({ token: '123456', email: 'u@example.com' });
    expect(verified).toMatchObject({ success: true, user: { id: 7 } });
    expect(captured.isAuthenticated).toBe(true);
    expect(hooks.afterLogin).toHaveBeenCalledTimes(1);
  });

  it('a normal session response is never read as a legacy MFA challenge', async () => {
    await mountAnonymous();
    routes['/login'] = () => json({ msg: 'Login successful', user: USER, message: 'mfa is optional' });
    routes['/user/@me'] = () => json({ user: USER });
    let result: any;
    await act(async () => { result = await captured.login('u@example.com', 'pw'); });
    expect(result.success).toBe(true);
    expect(captured.mfaPending).toBeNull();
  });

  it('changeEmail in localStorage mode stores the re-issued tokens instead of probing with the stale ones', async () => {
    localStorage.setItem('auth_access_token', 'OLD');
    localStorage.setItem('auth_refresh_token', 'OLDR');
    localStorage.setItem('auth_cookies_blocked', 'true');
    let changed = false;
    const NEW_USER = { ...USER, email: 'new@example.com' };
    routes['/check-auth'] = (init) => (bearer(init) === 'Bearer OLD' ? json({ msg: 'ok' }) : json({ error: 'x' }, 401));
    routes['/user/@me'] = (init) => {
      const auth = bearer(init);
      if (auth === 'Bearer NEW') return json({ user: NEW_USER });
      // 0.2.12 looks the user up by the token's email: gone after the change.
      if (auth === 'Bearer OLD') return changed ? json({ error: 'User not found' }, 404) : json({ user: USER });
      return json({ error: 'missing token' }, 401); // cookies blocked
    };
    await render(<AuthProvider config={config()}><Probe /></AuthProvider>);
    await waitFor(() => !captured.loading && captured.user !== null, 'signed in');

    routes['/change-email'] = () => {
      changed = true;
      return json({ message: 'Email changed', user: NEW_USER, access_token: 'NEW', refresh_token: 'NEWR' });
    };
    let result: any;
    await act(async () => { result = await captured.changeEmail('new@example.com', 'pw'); });
    expect(result).toMatchObject({ success: true, user: { email: 'new@example.com' } });
    expect(captured.isAuthenticated).toBe(true);
    expect(captured.user).toMatchObject({ email: 'new@example.com' });
    expect(localStorage.getItem('auth_access_token')).toBe('NEW');
    expect(localStorage.getItem('auth_refresh_token')).toBe('NEWR');
  });
});
