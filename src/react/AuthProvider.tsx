/**
 * AuthProvider - Main React component for authentication
 * Extracted and refined from brakit-web and pdfwhiz_frontend
 */

import React, { useState, useEffect, useRef, useCallback, useMemo, ReactNode } from 'react';
import { AuthContext } from './AuthContext';
import { AuthClient } from '../core/AuthClient';
import { TokenStorage } from '../core/TokenStorage';
import { waitForPopupResult } from '../core/waitForPopupResult';
import {
  OAUTH_MESSAGE_TYPE,
  OAUTH_NONCE_PARAM,
  gcStoredOAuthResults,
  generateOAuthNonce,
  getOAuthGlobalState,
  getSafeLocalStorage,
  getSafeSessionStorage,
} from '../core/oauthChannel';
import {
  type OAuthUrlResult,
  getCurrentHref,
  parseOAuthCallbackUrl,
  scrubOAuthParamsFromLocation,
} from '../core/oauthUrl';
import { HookManager } from '../extensibility/hooks';
import { validateConfig } from '../config/validator';
import type { AuthConfig, AuthResponse, User } from '../core/types';
import type { HookHandlers } from '../extensibility/hooks';

/** sessionStorage marker set right before a full-page OAuth redirect, so
 * that on return a bare `?error=` is only treated as an OAuth error when we
 * actually started an OAuth redirect (apps use ?error= for other things). */
const OAUTH_REDIRECT_MARKER_KEY = 'headlesskits_oauth_redirect_started';
const OAUTH_REDIRECT_MARKER_TTL_MS = 15 * 60 * 1000;
/** localStorage key written on logout so other tabs drop their session. */
const LOGOUT_BROADCAST_KEY = 'headlesskits_auth_logout';

function setOAuthRedirectMarker(): void {
  const ss = getSafeSessionStorage();
  try {
    ss?.setItem(OAUTH_REDIRECT_MARKER_KEY, String(Date.now()));
  } catch {
    // Storage blocked: redirect-flow errors just won't be surfaced.
  }
}

/** Read and remove the marker. True if it was set recently. */
function consumeOAuthRedirectMarker(): boolean {
  const ss = getSafeSessionStorage();
  if (!ss) return false;
  try {
    const raw = ss.getItem(OAUTH_REDIRECT_MARKER_KEY);
    if (raw === null) return false;
    ss.removeItem(OAUTH_REDIRECT_MARKER_KEY);
    const at = Number(raw);
    return Number.isFinite(at) && Date.now() - at < OAUTH_REDIRECT_MARKER_TTL_MS;
  } catch {
    return false;
  }
}

/**
 * Pick up an OAuth result from a full-page redirect return, synchronously.
 *
 * Runs before any await in the init effect and scrubs the URL in the same
 * tick, so tokens or codes never survive into history, analytics
 * ($current_url) or a hook. The parsed result is stashed per page load
 * (see getOAuthGlobalState) so a StrictMode re-run or a remounted provider
 * still sees it after the URL has been cleaned.
 *
 * URLs carrying `oauth_nonce` belong to a popup callback and are left for
 * completeOAuthPopup() / <OAuthCallback /> on that page.
 */
function takeOAuthRedirectResult(): OAuthUrlResult | null {
  const state = getOAuthGlobalState();
  if (state.pendingRedirect && Date.now() - state.pendingRedirect.at < 5 * 60 * 1000) {
    return state.pendingRedirect.result;
  }

  const href = getCurrentHref();
  const startedRedirect = consumeOAuthRedirectMarker();
  if (!href) return null;

  const parsed = parseOAuthCallbackUrl(href);
  if (!parsed.hasOAuthParams || parsed.nonce) return null;

  const { result } = parsed;
  if (result.kind === 'none') return null;
  // A bare ?error= on a page we did not send to OAuth is the app's own
  // business; leave it (and the URL) alone.
  if (result.kind === 'error' && result.error !== 'missing_tokens' && !startedRedirect) return null;

  scrubOAuthParamsFromLocation({ includeError: result.kind === 'error' });
  state.pendingRedirect = { result, at: Date.now() };
  return result;
}

function clearPendingOAuthRedirect(): void {
  getOAuthGlobalState().pendingRedirect = null;
}

/** Insert ?oauth_nonce= into a callback path, before any #fragment. */
function withNonce(path: string, nonce: string): string {
  const hashAt = path.indexOf('#');
  const base = hashAt === -1 ? path : path.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : path.slice(hashAt);
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}${OAUTH_NONCE_PARAM}=${encodeURIComponent(nonce)}${hash}`;
}

/** Serialize config for memo identity; null if it cannot be serialized. */
function configIdentity(config: unknown): string | null {
  try {
    return JSON.stringify(config ?? null);
  } catch {
    return null;
  }
}

export interface AuthProviderProps {
  children: ReactNode;
  config?: Partial<AuthConfig>;
  hooks?: HookHandlers;
  onReady?: () => void;
  storageAdapter?: any; // Custom storage adapter (e.g., AsyncStorageAdapter for React Native)
}

/**
 * Main AuthProvider component
 */
export const AuthProvider: React.FC<AuthProviderProps> = ({
  children,
  config: userConfig,
  hooks: userHooks = {},
  onReady,
  storageAdapter,
}) => {
  // Validate and normalize config.
  //
  // Keyed on the config's serialized value, not its object identity. Every
  // known consumer passes an inline `config={{ ... }}` literal, so keying on
  // identity rebuilt storage and AuthClient on every parent re-render: the
  // unmount-cleanup effect then cleared the OLD client's proactive refresh
  // timer while the NEW client had none scheduled (silently ending proactive
  // refresh), and in-tab refresh dedup (per AuthClient instance) stopped
  // covering callers holding different instances.
  const configKey = configIdentity(userConfig);
  const config = useMemo(() => {
    if (!userConfig?.apiBaseUrl) {
      throw new Error('@headlesskit/react-auth: apiBaseUrl is required in config');
    }
    return validateConfig(userConfig);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configKey === null ? userConfig : configKey]);

  // Initialize core services
  const storage = useMemo(() => new TokenStorage(config.storageStrategy, storageAdapter), [config.storageStrategy, storageAdapter]);
  const client = useMemo(() => new AuthClient(config, storage), [config, storage]);
  
  // Initialize hook manager
  const hookManager = useMemo(() => {
    const manager = new HookManager({ config, storage, client });
    
    // Register user-provided hooks
    Object.entries(userHooks).forEach(([hookName, handler]) => {
      if (handler) {
        manager.register(hookName as any, handler);
      }
    });
    
    return manager;
  }, [config, storage, client, userHooks]);

  // State
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [isRefreshingToken, setIsRefreshingToken] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [oauthError, setOAuthError] = useState<string | null>(null);
  const hasCheckedAuth = useRef(false);
  const pendingTokens = useRef<{ access_token: string; refresh_token: string } | null>(null);
  // Guards the visibilitychange re-validation effect below against an
  // overlapping second call - a ref so it survives that effect
  // re-subscribing mid-flight, unlike a plain closure variable.
  const isRevalidatingOnFocus = useRef(false);

  /**
   * Refresh access token
   */
  const refreshAccessToken = useCallback(async (): Promise<boolean> => {
    // isRefreshingToken is UI-display state only (so consumers can show a
    // "refreshing..." indicator) - it must never gate whether this
    // actually calls client.refreshToken(). The old gate here slept a
    // FIXED 100ms and returned the stale, closure-captured isAuthenticated
    // value instead of the real result - fine when a refresh reliably
    // finished inside 100ms (true in practice while the proactive
    // scheduler kept access tokens from ever really expiring), but a
    // concurrent caller whose refresh takes longer (slow network, server
    // under load) got a stale "true" back, retried the ORIGINAL request
    // with the still-expired token via createAuthFetch, got a second 401,
    // and had no retries left (maxRetries defaults to 1) - a hard failure
    // for what should have been a transparent, successful retry.
    // client.refreshToken() already dedupes correctly on its own - a
    // shared in-flight promise within this tab, a cross-tab lock across
    // tabs - so every caller just awaits the SAME real result instead of
    // each reimplementing (and in this case, getting wrong) its own
    // dedup. This matters more now that enableProactiveRefresh can be
    // turned off: with no proactive timer, every return from more than
    // one access-token lifetime idle goes through this exact reactive
    // path, instead of rarely needing it at all.
    setIsRefreshingToken(true);

    try {
      await hookManager.trigger('beforeTokenRefresh', {});

      const success = await client.refreshToken();

      await hookManager.trigger('afterTokenRefresh', { success });

      // A network blip or 5xx during refresh says nothing about the session;
      // only flip to logged-out when the refresh token was actually refused
      // (or there is none).
      const failure = client.getLastRefreshFailure();
      if (success || failure === 'rejected' || failure === 'no_refresh_token') {
        setIsAuthenticated(success);
      }
      return success;
    } catch (error: any) {
      await hookManager.trigger('onTokenRefreshError', { error });
      return false;
    } finally {
      setIsRefreshingToken(false);
    }
  }, [client, hookManager]);

  /**
   * Fetch user data
   */
  const fetchUserData = useCallback(async (allowRefresh: boolean = true): Promise<boolean> => {
    try {
      const hasLocalStorageTokens = await storage.shouldUseLocalStorage();
      const hasPendingTokens = pendingTokens.current !== null;

      const userData = await client.getUser();
      
      // Transform user if hook is registered
      const transformedUser = await hookManager.trigger('transformUser', { user: userData });
      const finalUser = transformedUser.user || userData;
      
      setUser(finalUser);

      // Clear pending tokens on success
      if (hasPendingTokens) {
        console.log('[AuthProvider] Cookies work! Discarding pending tokens');
        pendingTokens.current = null;
        await storage.clearTokens();
      } else if (!hasLocalStorageTokens) {
        await storage.clearTokens();
      }
      return true;
    } catch (error: any) {
      // Handle 401 - cookies might be blocked
      if (error.message?.includes('401') && pendingTokens.current) {
        console.log('[AuthProvider] Cookies blocked! Switching to localStorage mode');
        await storage.setTokens(pendingTokens.current.access_token, pendingTokens.current.refresh_token);
        pendingTokens.current = null;

        // Retry (pendingTokens is now null, so this branch cannot repeat)
        return fetchUserData(allowRefresh);
      }

      // Handle token refresh for localStorage mode. At most ONE refresh
      // and retry: this used to recurse unconditionally, so a backend whose
      // refresh succeeds but whose /user/@me keeps answering 401 (clock
      // skew, misrouted cookie domain) looped refresh -> 401 -> refresh
      // forever.
      if (allowRefresh && (error.message?.includes('401') || error.message?.includes('422'))) {
        const refreshed = await refreshAccessToken();
        if (refreshed) {
          return fetchUserData(false);
        }
      }

      setUser(null);
      return false;
    }
  }, [client, storage, hookManager, refreshAccessToken]);

  /**
   * Complete authentication (after login/signup/oauth)
   */
  const completeAuthentication = useCallback(async (tokens: { access_token: string; refresh_token: string }) => {
    // If using localStorage-only strategy, store tokens immediately
    // Otherwise, use pendingTokens pattern for cookie detection
    if (config.storageStrategy === 'localStorage-only') {
      await storage.setTokens(tokens.access_token, tokens.refresh_token);
    } else {
      pendingTokens.current = tokens;
    }
    
    setIsAuthenticated(true);
    const ok = await fetchUserData();
    if (!ok) {
      // The tokens could not be used to load the user (rejected, or both
      // cookie and bearer modes failed). Previously this left
      // isAuthenticated=true with user=null, and a popup login resolved
      // { success: true } for a dead session. Callers that must fail hard
      // (OAuth) check the return value.
      pendingTokens.current = null;
      setIsAuthenticated(false);
      return false;
    }

    // Initialize JWT-aware refresh scheduling
    client.initializeRefreshSchedule(tokens.access_token);
    return true;
  }, [fetchUserData, client, storage, config.storageStrategy]);

  /**
   * Finish a login whose response may or may not carry tokens in the body
   * (cookie delivery mode returns only `user`). Throws if no usable session
   * resulted.
   */
  const completeFromAuthResponse = useCallback(async (response: AuthResponse): Promise<boolean> => {
    if (response.access_token && response.refresh_token) {
      return completeAuthentication({
        access_token: response.access_token,
        refresh_token: response.refresh_token,
      });
    }
    // Cookie mode: the backend set httpOnly cookies (or, for login/signup,
    // issued no session yet, e.g. an MFA challenge). Only stay
    // "authenticated" if the user actually loads.
    setIsAuthenticated(true);
    const ok = await fetchUserData();
    if (!ok) setIsAuthenticated(false);
    return ok;
  }, [completeAuthentication, fetchUserData]);

  /**
   * Turn an OAuth result (from the URL of a redirect return, or delivered
   * by a popup) into an authenticated session. Throws on failure.
   */
  const establishOAuthSession = useCallback(async (result: OAuthUrlResult) => {
    if (result.kind === 'error') {
      throw new Error(result.error);
    }
    // Same as login(): drop any previous session's stored tokens first.
    await storage.clearTokens();
    pendingTokens.current = null;

    let ok: boolean;
    if (result.kind === 'tokens') {
      ok = await completeAuthentication({ access_token: result.access_token, refresh_token: result.refresh_token });
    } else if (result.kind === 'code') {
      // exchangeOAuthCode dedupes by code, so StrictMode double effects or
      // a popup/redirect race never spend the single-use code twice.
      const response = await client.exchangeOAuthCode(result.code);
      ok = await completeFromAuthResponse(response);
    } else {
      // Cookie-only delivery: nothing in the URL, cookies already set.
      ok = await completeFromAuthResponse({});
    }
    if (!ok) {
      throw new Error('oauth_session_failed');
    }
    setOAuthError(null);
  }, [client, storage, completeAuthentication, completeFromAuthResponse]);

  /**
   * Check authentication status
   */
  const checkAuth = useCallback(async (): Promise<void> => {
    try {
      const usingLocalStorage = await storage.shouldUseLocalStorage();
      const hasPendingTokens = pendingTokens.current !== null;

      if (hasPendingTokens) {
        setLoading(false);
        return;
      }

      // Smart refresh: If localStorage mode and access token missing but refresh exists, try refresh first
      if (usingLocalStorage) {
        const accessToken = await storage.getAccessToken();
        const refreshToken = await storage.getRefreshToken();
        
        if (!accessToken && refreshToken) {
          console.log('[AuthProvider] Access token missing but refresh exists, attempting refresh...');
          const refreshed = await refreshAccessToken();
          if (!refreshed) {
            const failure = client.getLastRefreshFailure();
            if (failure === 'network' || failure === 'server') {
              // Transient: keep the refresh token for the next attempt.
              console.log('[AuthProvider] Refresh failed transiently, keeping stored tokens');
              setLoading(false);
              return;
            }
            console.log('[AuthProvider] Refresh failed, logging out');
            setIsAuthenticated(false);
            setUser(null);
            await storage.clearTokens();
            setLoading(false);
            return;
          }
          console.log('[AuthProvider] Token refreshed successfully');
        }
      }

      const isAuth = await client.checkAuth();
      
      if (isAuth) {
        setIsAuthenticated(true);
        await fetchUserData();
      } else {
        // 401/422 - try refresh and retry
        console.log('[AuthProvider] checkAuth failed, attempting token refresh...');
        const refreshed = await refreshAccessToken();
        if (refreshed) {
          console.log('[AuthProvider] Token refreshed, retrying checkAuth...');
          setIsAuthenticated(true);
          await fetchUserData();
        } else {
          const failure = client.getLastRefreshFailure();
          if (failure === 'network' || failure === 'server') {
            // Transient (offline, backend restarting): keep stored tokens
            // and current state so the session survives; a later check or
            // request will recover it.
            console.log('[AuthProvider] Token refresh failed transiently, keeping session');
          } else {
            console.log('[AuthProvider] Token refresh failed, logging out');
            setIsAuthenticated(false);
            setUser(null);
            await storage.clearTokens();
          }
        }
      }
    } catch (error) {
      console.error('[AuthProvider] checkAuth error:', error);
      setIsAuthenticated(false);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [client, storage, fetchUserData, refreshAccessToken]);

  /**
   * Initialize auth on mount.
   *
   * takeOAuthRedirectResult() runs synchronously here, before the first
   * await, and scrubs tokens / codes / errors from the URL in the same
   * tick. The hasCheckedAuth ref keeps StrictMode's double-invoked effect
   * from processing twice within one instance; the per-page-load stash and
   * exchangeOAuthCode's dedupe cover a remounted instance.
   */
  useEffect(() => {
    if (hasCheckedAuth.current) return;
    hasCheckedAuth.current = true;

    const oauthResult = takeOAuthRedirectResult();

    (async () => {
      if (oauthResult) {
        try {
          await establishOAuthSession(oauthResult);
        } catch (error: any) {
          const message = error?.message || 'oauth_failed';
          setOAuthError(message);
          await hookManager.trigger('onAuthError', { error: error instanceof Error ? error : new Error(message) });
          // The user may still hold an earlier valid session.
          await checkAuth();
        } finally {
          clearPendingOAuthRedirect();
          setLoading(false);
        }
      } else {
        await checkAuth();
      }

      onReady?.();
    })();
  }, [establishOAuthSession, checkAuth, hookManager, onReady]);

  /**
   * Re-validate auth when the tab regains visibility.
   *
   * The proactive refresh schedule (AuthClient.scheduleTokenRefresh) is a
   * setTimeout chain - browsers throttle or fully suspend timers in a
   * backgrounded tab, and an OS-level sleep stops JS execution entirely.
   * A tab left idle for hours (closed laptop lid, long meeting, etc.) can
   * come back to an access token that's been expired the whole time with
   * no refresh ever having fired, and nothing else notices until the user
   * happens to trigger an authenticated request - at which point
   * createAuthFetch's reactive 401 handling *should* recover it, but if
   * the first thing they do is a request that bypasses that wrapper (or
   * the refresh race loses for an unrelated reason), they get silently
   * bounced to a login screen with zero warning, mid-interaction, for what
   * looks to them like no reason at all.
   *
   * checkAuth() already does the right escalation - a cheap "am I still
   * logged in" check, only falling back to a real refresh if that fails -
   * so re-running it on every genuine hidden->visible transition costs one
   * lightweight request in the common case (token still valid) and
   * recovers the rare "expired while away" case immediately on return,
   * instead of waiting for the user to stumble into it. Guarded to run
   * only in a real browser document (React Native has no
   * `visibilitychange` - see AppState for the RN equivalent, intentionally
   * not handled here).
   *
   * Deliberately skipped while `navigator.onLine` is false. Both
   * `client.checkAuth()` and `_performRefresh()` catch a thrown network
   * error and return `false` from that catch block - the exact same value
   * they return for a real 401 - so without this check, a tab waking from
   * sleep or coming off airplane mode with no network *yet* (the dominant
   * real-world version of the "idle tab" scenario this effect targets)
   * would read as "session expired" and log a still-valid session out,
   * reproducing the silent-bounce bug this effect exists to fix instead of
   * preventing it. `navigator.onLine` is a coarse, best-effort signal (it
   * can read true while a request still fails for some other transient
   * reason) rather than a true connectivity check, but it reliably covers
   * the no-network-at-all case without touching checkAuth()/refreshToken()'s
   * existing error handling - which every other caller (the mount check,
   * the reactive 401 path) already depends on behaving as it does today.
   *
   * `isRevalidatingOnFocus` is a ref, not a local closure variable, so it
   * survives this effect re-subscribing when `isAuthenticated`/`checkAuth`
   * change identity mid-flight (e.g. because a check already in progress
   * flips `isRefreshingToken`) - a plain closure variable would reset to
   * false on every re-subscribe and stop guarding against an overlapping
   * second call from a second focus event during that window.
   */
  useEffect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
      return;
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (isRevalidatingOnFocus.current || !isAuthenticated) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      isRevalidatingOnFocus.current = true;
      checkAuth().finally(() => {
        isRevalidatingOnFocus.current = false;
      });
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [isAuthenticated, checkAuth]);

  /**
   * Login
   */
  const login = useCallback(async (email: string, password: string) => {
    try {
      await hookManager.trigger('beforeLogin', { email });
      
      await storage.clearTokens();
      pendingTokens.current = null;

      const response = await client.login(email, password);

      await completeFromAuthResponse(response);

      await hookManager.trigger('afterLogin', { user: response.user!, tokens: response });

      return { success: true };
    } catch (error: any) {
      await hookManager.trigger('onLoginError', { email, error });
      setIsAuthenticated(false);
      return { success: false, error: error.message };
    }
  }, [client, storage, hookManager, completeFromAuthResponse]);

  /**
   * Signup
   */
  const signup = useCallback(async (credentials: any) => {
    try {
      await hookManager.trigger('beforeSignup', credentials);
      
      await storage.clearTokens();
      pendingTokens.current = null;

      const response = await client.signup(credentials);

      await completeFromAuthResponse(response);

      await hookManager.trigger('afterSignup', { user: response.user!, tokens: response });

      return { success: true, message: response.message };
    } catch (error: any) {
      await hookManager.trigger('onSignupError', { email: credentials.email, error });
      setIsAuthenticated(false);
      return { success: false, error: error.message };
    }
  }, [client, storage, hookManager, completeFromAuthResponse]);

  /**
   * Drop every piece of local session state: React state, pending tokens,
   * the refresh timer, any in-flight refresh (its result is discarded,
   * see AuthClient.cleanup) and stored tokens. cleanup() runs BEFORE
   * clearTokens() so a refresh landing in between cannot write tokens back.
   */
  const resetLocalSession = useCallback(async () => {
    setIsAuthenticated(false);
    setUser(null);
    pendingTokens.current = null;
    await client.cleanup();
    await storage.clearTokens();
  }, [client, storage]);

  /** Tell other tabs of this origin that the session ended. */
  const broadcastLogout = useCallback(() => {
    const ls = getSafeLocalStorage();
    if (!ls) return;
    try {
      ls.setItem(LOGOUT_BROADCAST_KEY, `${Date.now()}:${Math.random().toString(36).slice(2)}`);
      ls.removeItem(LOGOUT_BROADCAST_KEY);
    } catch {
      // Best effort.
    }
  }, []);

  /**
   * Logout. Local state is cleared whether or not the server call
   * succeeds (previously a failed server logout left the UI showing the
   * user as logged in while tokens were already gone).
   */
  const logout = useCallback(async () => {
    let failure: any = null;
    try {
      await hookManager.trigger('beforeLogout', {});
      await client.logout();
    } catch (error: any) {
      failure = error;
    }

    await resetLocalSession();
    broadcastLogout();

    if (failure) {
      await hookManager.trigger('onLogoutError', { error: failure });
      return { success: false, error: failure?.message };
    }
    await hookManager.trigger('afterLogout', {});
    return { success: true };
  }, [client, hookManager, resetLocalSession, broadcastLogout]);

  /**
   * Another tab logged out: drop this tab's session too, without calling
   * the server again (the other tab already did) and without touching
   * storage (already cleared, and this tab must not race a fresh login).
   */
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== LOGOUT_BROADCAST_KEY || !event.newValue) return;
      setIsAuthenticated(false);
      setUser(null);
      pendingTokens.current = null;
      void client.cleanup();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [client]);

  /**
   * Refresh user data
   */
  const refreshUser = useCallback(async (): Promise<User | null> => {
    try {
      const userData = await client.getUser();
      const transformedUser = await hookManager.trigger('transformUser', { user: userData });
      const finalUser = transformedUser.user || userData;
      setUser(finalUser);
      return finalUser;
    } catch (error) {
      console.error('[AuthProvider] refreshUser error:', error);
      return null;
    }
  }, [client, hookManager]);

  /**
   * Update user
   */
  const updateUser = useCallback(async (userData: Partial<User>) => {
    try {
      await hookManager.trigger('beforeUserUpdate', { data: userData });
      
      const updatedUser = await client.updateUser(userData);
      setUser(updatedUser);

      await hookManager.trigger('afterUserUpdate', { user: updatedUser });

      return { success: true, user: updatedUser };
    } catch (error: any) {
      await hookManager.trigger('onUserUpdateError', { error });
      return { success: false, error: error.message };
    }
  }, [client, hookManager]);

  /**
   * Update password
   */
  const updatePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    try {
      await hookManager.trigger('beforePasswordUpdate', {});
      
      await client.updatePassword(currentPassword, newPassword);

      await hookManager.trigger('afterPasswordUpdate', {});
    } catch (error: any) {
      await hookManager.trigger('onPasswordUpdateError', { error });
      throw error;
    }
  }, [client, hookManager]);

  /**
   * Full-page OAuth redirect (browser only). Sets a sessionStorage marker
   * so that, on return, a `?error=` from the backend is recognised as an
   * OAuth error (surfaced via `oauthError`) rather than ignored.
   */
  const redirectOAuthLogin = useCallback((provider: 'google' | 'microsoft', redirectPath?: string) => {
    if (typeof window === 'undefined' || typeof window.location === 'undefined') {
      console.error('[AuthProvider] OAuth login is only available in browser environments');
      return;
    }

    const redirectUri = redirectPath
      ? `${window.location.origin}?redirect=${encodeURIComponent(redirectPath)}`
      : window.location.origin;

    const url = client.getOAuthUrl(provider, redirectUri);
    setOAuthRedirectMarker();
    window.location.href = url;
  }, [client]);

  /**
   * Google OAuth login (browser only, full-page redirect)
   */
  const googleLogin = useCallback(
    (redirectPath?: string) => redirectOAuthLogin('google', redirectPath),
    [redirectOAuthLogin]
  );

  /**
   * Microsoft OAuth login (browser only, full-page redirect)
   */
  const microsoftLogin = useCallback(
    (redirectPath?: string) => redirectOAuthLogin('microsoft', redirectPath),
    [redirectOAuthLogin]
  );

  /**
   * Open OAuth in a popup window. Resolves when the popup's callback page
   * (completeOAuthPopup / <OAuthCallback />, or a legacy hand-written page
   * that posts { type: 'oauth-tokens', ... }) reports back.
   * Falls back to full-page redirect if popups are blocked.
   *
   * A fresh nonce is appended to the callback URL as `oauth_nonce`; the
   * backend preserves it, and the callback page echoes it on every channel
   * so this opener can still receive the result when Google/Microsoft COOP
   * has nulled `window.opener` in the popup.
   */
  const oauthLoginPopup = useCallback(async (
    provider: 'google' | 'microsoft',
    callbackPath: string = '/auth/oauth-callback',
    customParams?: Record<string, string>
  ): Promise<{ success: boolean; error?: string }> => {
    if (typeof window === 'undefined' || typeof window.open !== 'function' || typeof window.location === 'undefined') {
      console.error('[AuthProvider] OAuth popup login is only available in browser environments');
      return { success: false, error: 'unsupported_environment' };
    }

    const nonce = generateOAuthNonce();
    gcStoredOAuthResults();
    const callbackUrl = `${window.location.origin}${withNonce(callbackPath, nonce)}`;
    const url = client.getOAuthUrl(provider, callbackUrl, customParams);

    const width = 500;
    const height = 650;
    const left = window.screenX + (window.outerWidth - width) / 2;
    const top = window.screenY + (window.outerHeight - height) / 2;
    const features = `popup=yes,width=${width},height=${height},left=${left},top=${top},scrollbars=yes,resizable=yes`;

    const popup = window.open(url, 'oauth_popup', features);

    if (!popup || popup.closed) {
      if (config.debug) {
        console.warn('[AuthProvider] Popup blocked, falling back to redirect');
      }
      redirectOAuthLogin(provider);
      return { success: false, error: 'popup_blocked' };
    }

    try {
      popup.focus();
    } catch {
      // Ignore.
    }

    // The "wait for result / closed / timeout" mechanic lives in
    // waitForPopupResult (src/core) so it is unit-tested without React.
    return waitForPopupResult({
      popup,
      expectedOrigin: window.location.origin,
      messageType: OAUTH_MESSAGE_TYPE,
      nonce,
      onTokens: (tokens) => establishOAuthSession({ kind: 'tokens', ...tokens }),
      onCode: (code) => establishOAuthSession({ kind: 'code', code }),
      onCookieSession: () => establishOAuthSession({ kind: 'none' }),
    });
  }, [client, config.debug, establishOAuthSession, redirectOAuthLogin]);

  const googleLoginPopup = useCallback(
    (callbackPath?: string, customParams?: Record<string, string>) => oauthLoginPopup('google', callbackPath, customParams),
    [oauthLoginPopup]
  );

  const microsoftLoginPopup = useCallback(
    (callbackPath?: string, customParams?: Record<string, string>) => oauthLoginPopup('microsoft', callbackPath, customParams),
    [oauthLoginPopup]
  );

  /**
   * Get access token for making authenticated API calls
   */
  const getAccessToken = useCallback(async (options?: { forceRefresh?: boolean }) => {
    return client.getAccessToken(options);
  }, [client]);

  /**
   * Request password reset email
   */
  const requestPasswordReset = useCallback(async (email: string) => {
    return client.requestPasswordReset(email);
  }, [client]);

  /**
   * Complete password reset with token and new password
   */
  const resetPassword = useCallback(async (token: string, newPassword: string) => {
    return client.resetPassword(token, newPassword);
  }, [client]);

  /**
   * Resend email verification
   */
  const resendVerificationEmail = useCallback(async () => {
    return client.resendVerificationEmail();
  }, [client]);

  /**
   * Upload profile picture
   */
  const uploadProfilePicture = useCallback(async (file: File | Blob) => {
    const result = await client.uploadProfilePicture(file);
    // Refresh user data to pick up new profile picture URL
    await refreshUser();
    return result;
  }, [client, refreshUser]);

  /**
   * Change email address.
   * Backend re-issues tokens bound to the new email; we complete
   * authentication with them (localStorage mode) and refresh user state.
   */
  const changeEmail = useCallback(async (newEmail: string, password: string) => {
    try {
      const response = await client.changeEmail(newEmail, password);

      if (response.access_token && response.refresh_token) {
        await completeAuthentication({
          access_token: response.access_token,
          refresh_token: response.refresh_token,
        });
      }
      if (response.user) {
        setUser(response.user);
      } else {
        await refreshUser();
      }

      await hookManager.trigger('afterUserUpdate', { user: response.user });

      return { success: true, message: response.message, user: response.user };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }, [client, completeAuthentication, refreshUser, hookManager]);

  /**
   * Delete the authenticated user's account, then clear local session.
   */
  const deleteAccount = useCallback(async (password?: string) => {
    try {
      const result = await client.deleteAccount(password);

      await resetLocalSession();
      broadcastLogout();

      return { success: true, message: result.message };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }, [client, resetLocalSession, broadcastLogout]);

  const clearOAuthError = useCallback(() => setOAuthError(null), []);

  const getOAuthProviders = useCallback(() => client.getOAuthProviders(), [client]);

  /**
   * Verify MFA token
   */
  const verifyMfa = useCallback(async (email: string, mfaToken: string) => {
    const response = await client.verifyMfa(email, mfaToken);
    if (response.access_token && response.refresh_token) {
      await completeAuthentication({
        access_token: response.access_token,
        refresh_token: response.refresh_token,
      });
    }
    return response;
  }, [client, completeAuthentication]);

  /**
   * Cleanup on unmount
   */
  useEffect(() => {
    return () => {
      if (config.debug) {
        console.log('[AuthProvider] Cleaning up refresh schedule');
      }
      client.clearRefreshSchedule();
    };
  }, [client, config.debug]);

  // Expose resolved config so child hooks (useSessions, useAuditLogs, useAdmin) can derive URLs
  const resolvedConfig = client.getConfig();

  const contextValue = {
    isAuthenticated,
    loading,
    isRefreshingToken,
    user,
    config: resolvedConfig,
    login,
    signup,
    logout,
    refreshUser,
    refreshAccessToken,
    updateUser,
    updatePassword,
    requestPasswordReset,
    resetPassword,
    resendVerificationEmail,
    uploadProfilePicture,
    changeEmail,
    deleteAccount,
    verifyMfa,
    googleLogin,
    microsoftLogin,
    googleLoginPopup,
    microsoftLoginPopup,
    checkAuth,
    getAccessToken,
    oauthError,
    clearOAuthError,
    getOAuthProviders,
  };

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  );
};

export default AuthProvider;
