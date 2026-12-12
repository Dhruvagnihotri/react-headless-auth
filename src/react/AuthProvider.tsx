/**
 * AuthProvider - Main React component for authentication
 * Extracted and refined from brakit-web and pdfwhiz_frontend
 */

import React, { useState, useEffect, useRef, useCallback, useMemo, ReactNode } from 'react';
import { AuthContext, type AuthContextValue, type OAuthPopupResult, type VerifyMfaFn } from './AuthContext';
import { AuthClient } from '../core/AuthClient';
import { TokenStorage, namespacedKey } from '../core/TokenStorage';
import { waitForPopupResult } from '../core/waitForPopupResult';
import {
  OAUTH_MESSAGE_TYPE,
  OAUTH_NONCE_PARAM,
  clearPendingOAuthRedirects,
  consumeOAuthRedirect,
  gcStoredOAuthResults,
  generateOAuthNonce,
  getOAuthGlobalState,
  getSafeLocalStorage,
  hasPendingOAuthRedirect,
  rememberOAuthRedirect,
  sanitizeReturnTo,
} from '../core/oauthChannel';
import {
  type OAuthUrlResult,
  getCurrentHref,
  parseOAuthCallbackUrl,
  scrubOAuthParamsFromLocation,
} from '../core/oauthUrl';
import { AuthError, hasStatus } from '../core/errors';
import { createLogger, type ResolvedLogger } from '../core/logger';
import { HookManager } from '../extensibility/hooks';
import { validateConfig } from '../config/validator';
import type {
  AuthConfig,
  AuthResponse,
  User,
  StorageAdapter,
  MfaChallenge,
  AuthActionResult,
  SignupResult,
  OAuthProvider,
  OAuthRedirectOptions,
  OAuthPopupOptions,
} from '../core/types';
import type { HookHandlers, LogoutSource } from '../extensibility/hooks';

/** localStorage key written on logout so other tabs drop their session. */
const LOGOUT_BROADCAST_KEY = 'headlesskits_auth_logout';
/** localStorage key written on login so other tabs re-check their session. */
const LOGIN_BROADCAST_KEY = 'headlesskits_auth_login';
/** How long a redirect result stashed for this page load stays usable. */
const PENDING_REDIRECT_STASH_MS = 5 * 60 * 1000;

interface TakenRedirect {
  result: OAuthUrlResult;
  returnTo: string | null;
}

function isSyntheticCredentialError(result: OAuthUrlResult): boolean {
  return result.kind === 'error' && (result.error === 'missing_tokens' || result.error === 'mfa_ticket_missing');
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
 * A result is accepted only when its `oauth_nonce` matches a redirect this
 * tab started (see startRedirectLogin). Without that check any link could
 * carry an attacker's ?access_token= or ?oauth_code= and sign the visitor
 * into the attacker's account (login CSRF). A nonce that is not ours
 * belongs to a popup callback page and is left to completeOAuthPopup() or
 * the app's own callback page.
 */
function takeOAuthRedirectResult(log: ResolvedLogger): TakenRedirect | null {
  const state = getOAuthGlobalState();
  if (state.pendingRedirect && Date.now() - state.pendingRedirect.at < PENDING_REDIRECT_STASH_MS) {
    return { result: state.pendingRedirect.result, returnTo: state.pendingRedirect.returnTo ?? null };
  }

  const href = getCurrentHref();
  if (!href) return null;

  const parsed = parseOAuthCallbackUrl(href);
  if (!parsed.hasOAuthParams) return null;
  const { result, nonce } = parsed;

  if (nonce) {
    const pending = consumeOAuthRedirect(nonce);
    if (!pending) return null;
    scrubOAuthParamsFromLocation({ includeError: true });
    const returnTo = pending.returnTo ?? null;
    state.pendingRedirect = { result, at: Date.now(), returnTo };
    return { result, returnTo };
  }

  if (result.kind === 'error' && !isSyntheticCredentialError(result)) {
    // A bare ?error= is the app's own business unless we just sent this tab
    // to OAuth (the backend reports some failures, such as an invalid
    // state, without our redirect_uri and so without the nonce).
    if (!hasPendingOAuthRedirect()) return null;
    clearPendingOAuthRedirects();
    scrubOAuthParamsFromLocation({ includeError: true });
    state.pendingRedirect = { result, at: Date.now(), returnTo: null };
    return { result, returnTo: null };
  }

  if (result.kind !== 'none') {
    // Credentials without a nonce: never accepted. Scrub them so they do
    // not linger in history or analytics.
    scrubOAuthParamsFromLocation({ includeError: false });
    log.warn(
      '[AuthProvider] Ignored an OAuth result in the URL that has no oauth_nonce. ' +
        'Start OAuth with the library helpers (googleLogin, loginWithProvider, *LoginPopup) so results can be verified.'
    );
    if (hasPendingOAuthRedirect()) {
      clearPendingOAuthRedirects();
      const rejected: OAuthUrlResult = { kind: 'error', error: 'oauth_nonce_missing' };
      state.pendingRedirect = { result: rejected, at: Date.now(), returnTo: null };
      return { result: rejected, returnTo: null };
    }
  }
  return null;
}

function clearPendingOAuthRedirect(): void {
  getOAuthGlobalState().pendingRedirect = null;
}

/** Insert ?oauth_nonce= into a callback path or URL, before any #fragment. */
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

function currentPath(): string {
  try {
    const { pathname, search, hash } = window.location;
    return `${pathname}${search}${hash}`;
  } catch {
    return '/';
  }
}

function isMfaResponse(response: AuthResponse | null | undefined): boolean {
  const flag = response?.mfa_required as unknown;
  return flag === true || flag === 1 || flag === '1' || flag === 'true';
}

/**
 * flask-headless-auth 0.2.x answers a password login for an MFA account
 * with 200 `{ message: 'MFA token sent to your registered contact' }`: no
 * `mfa_required`, no tokens, no user. Every 0.2.x session response carries
 * tokens or a `user`, so that shape is read as an email-based challenge
 * (ticket null) instead of probing for a session that cannot exist.
 */
function isLegacyMfaLoginResponse(response: AuthResponse | null | undefined): boolean {
  if (!response || response.access_token || response.refresh_token || response.user) return false;
  return typeof response.message === 'string' && /\bmfa\b/i.test(response.message);
}

type SessionOutcome<TUser> =
  | { success: true; user: TUser }
  | { success: false; mfa?: MfaChallenge };

interface OAuthCompleteContext {
  returnTo?: string | null;
}

export interface AuthProviderProps<TUser = User> {
  children: ReactNode;
  config?: Partial<AuthConfig>;
  /**
   * Lifecycle hooks. Read on every event, so an inline object literal is
   * fine and never rebuilds the client.
   */
  hooks?: HookHandlers<TUser>;
  onReady?: () => void;
  /**
   * Custom token storage (e.g. AsyncStorageAdapter for React Native). The
   * first adapter is kept for the provider's lifetime; passing a new
   * instance of the same class on a later render (an inline `new
   * AsyncStorageAdapter(...)`) does not rebuild the client. Remount the
   * provider (change its `key`) to switch storage.
   */
  storageAdapter?: StorageAdapter;
  /**
   * Performs the post-login navigation of a full-page OAuth redirect
   * started with a `redirectPath` / `returnTo`. Pass your router's replace
   * for a soft navigation. Default: window.location.replace. Only ever
   * called with same-origin relative paths.
   */
  navigate?: (path: string) => void;
}

/**
 * Main AuthProvider component. `TUser` types `user` and the hooks; it
 * defaults to the library's User shape.
 */
export function AuthProvider<TUser = User>({
  children,
  config: userConfig,
  hooks: userHooks,
  onReady,
  storageAdapter,
  navigate,
}: AuthProviderProps<TUser>): React.ReactElement {
  // Validate and normalize config.
  //
  // Keyed on the config's serialized value, not its object identity. Every
  // known consumer passes an inline `config={{ ... }}` literal, so keying on
  // identity rebuilt storage and AuthClient on every parent re-render: the
  // unmount-cleanup effect then cleared the OLD client's proactive refresh
  // timer while the NEW client had none scheduled (silently ending proactive
  // refresh), and in-tab refresh dedup (per AuthClient instance) stopped
  // covering callers holding different instances. Functions (logger) do not
  // serialize, so they are read from the first config only.
  const configKey = configIdentity(userConfig);
  const config = useMemo(() => {
    if (!userConfig?.apiBaseUrl) {
      throw new Error('@headlesskit/react-auth: apiBaseUrl is required in config');
    }
    return validateConfig(userConfig);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configKey === null ? userConfig : configKey]);

  const log = useMemo(() => createLogger(config), [config]);

  // Keep the first adapter unless a different kind of adapter is passed,
  // so `storageAdapter={new AsyncStorageAdapter(AsyncStorage)}` inline does
  // not rebuild storage and the client on every render.
  const adapterRef = useRef<StorageAdapter | undefined>(storageAdapter);
  if (storageAdapter !== adapterRef.current) {
    const prev = adapterRef.current;
    const sameKind = !!storageAdapter && !!prev && Object.getPrototypeOf(storageAdapter) === Object.getPrototypeOf(prev);
    if (!sameKind) adapterRef.current = storageAdapter;
  }
  const adapter = adapterRef.current;

  // Initialize core services
  const storage = useMemo(
    () => new TokenStorage(config.storageStrategy, adapter, { namespace: config.storageNamespace, onWarn: log.warn }),
    [config.storageStrategy, config.storageNamespace, adapter, log]
  );
  const client = useMemo(() => new AuthClient<TUser>(config, storage), [config, storage]);

  const logoutKey = namespacedKey(config.storageNamespace, LOGOUT_BROADCAST_KEY);
  const loginKey = namespacedKey(config.storageNamespace, LOGIN_BROADCAST_KEY);

  // Latest props, read at event time.
  const hooksRef = useRef<HookHandlers<TUser> | undefined>(userHooks);
  hooksRef.current = userHooks;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  const hookManager = useMemo(
    () => new HookManager({ config, storage, client }, () => hooksRef.current, log.error),
    [config, storage, client, log]
  );

  // State
  const [isAuthenticated, setIsAuthenticatedState] = useState(false);
  const [loading, setLoading] = useState(true);
  const [isRefreshingToken, setIsRefreshingToken] = useState(false);
  const [user, setUserState] = useState<TUser | null>(null);
  const [oauthError, setOAuthError] = useState<string | null>(null);
  const [mfaPending, setMfaPendingState] = useState<MfaChallenge | null>(null);
  const hasCheckedAuth = useRef(false);
  const pendingTokens = useRef<{ access_token: string; refresh_token: string } | null>(null);
  // Guards the visibilitychange re-validation effect below against an
  // overlapping second call - a ref so it survives that effect
  // re-subscribing mid-flight, unlike a plain closure variable.
  const isRevalidatingOnFocus = useRef(false);
  const isRecheckingForOtherTab = useRef(false);
  // Mirrors of state for code that runs outside render.
  const isAuthRef = useRef(false);
  const userRef = useRef<TUser | null>(null);
  const mfaRef = useRef<MfaChallenge | null>(null);
  const activePopup = useRef<AbortController | null>(null);

  const setAuth = useCallback((value: boolean) => {
    isAuthRef.current = value;
    setIsAuthenticatedState(value);
  }, []);
  const setUser = useCallback((value: TUser | null) => {
    userRef.current = value;
    setUserState(value);
  }, []);
  const setMfaPending = useCallback((value: MfaChallenge | null) => {
    mfaRef.current = value;
    setMfaPendingState(value);
  }, []);

  /** Tell other tabs of this origin something happened (storage events only reach other tabs). */
  const broadcast = useCallback((key: string) => {
    const ls = getSafeLocalStorage();
    if (!ls) return;
    try {
      ls.setItem(key, `${Date.now()}:${Math.random().toString(36).slice(2)}`);
      ls.removeItem(key);
    } catch {
      // Best effort.
    }
  }, []);

  const notifyLogout = useCallback(async (source: LogoutSource) => {
    if (source === 'expired') await hookManager.trigger('onSessionExpired', {});
    await hookManager.trigger('onLogout', { source });
  }, [hookManager]);

  /** Navigate to a same-origin path after an OAuth redirect login. */
  const navigateAfterLogin = useCallback((path: string | null | undefined) => {
    const safe = sanitizeReturnTo(path);
    if (!safe || typeof window === 'undefined') return;
    if (safe === currentPath()) return;
    const go = navigateRef.current;
    try {
      if (go) go(safe);
      else window.location.replace(safe);
    } catch (error) {
      log.warn('[AuthProvider] Post-login navigation failed:', error);
    }
  }, [log]);

  const applyTransform = useCallback(async (userData: TUser): Promise<TUser> => {
    const transformed = await hookManager.trigger('transformUser', { user: userData });
    return (transformed?.user ?? userData) as TUser;
  }, [hookManager]);

  /**
   * Refresh access token
   */
  const refreshAccessToken = useCallback(async (): Promise<boolean> => {
    // isRefreshingToken is UI-display state only (so consumers can show a
    // "refreshing..." indicator) - it must never gate whether this
    // actually calls client.refreshToken(). client.refreshToken() already
    // dedupes correctly on its own - a shared in-flight promise within this
    // tab, a cross-tab lock across tabs - so every caller just awaits the
    // SAME real result.
    setIsRefreshingToken(true);

    try {
      await hookManager.trigger('beforeTokenRefresh', {});

      const success = await client.refreshToken();

      await hookManager.trigger('afterTokenRefresh', { success });

      // A network blip or 5xx during refresh says nothing about the session;
      // only flip to logged-out when the refresh token was actually refused
      // (or there is none).
      const failure = client.getLastRefreshFailure();
      if (success) {
        setAuth(true);
      } else if (failure === 'rejected' || failure === 'no_refresh_token') {
        const had = isAuthRef.current;
        setAuth(false);
        if (had) {
          setUser(null);
          await notifyLogout('expired');
        }
      }
      return success;
    } catch (error: any) {
      await hookManager.trigger('onTokenRefreshError', { error });
      return false;
    } finally {
      setIsRefreshingToken(false);
    }
  }, [client, hookManager, setAuth, setUser, notifyLogout]);

  /**
   * Fetch user data. Resolves the loaded (transformed) user, or null.
   */
  const fetchUserData = useCallback(async (allowRefresh: boolean = true): Promise<TUser | null> => {
    try {
      const hasLocalStorageTokens = await storage.shouldUseLocalStorage();
      const hasPendingTokens = pendingTokens.current !== null;

      // While probing whether cookies work (tokens pending), a 401 means
      // "cookies blocked, switch to bearer", not "token expired": refreshing
      // first just burns a refresh call that cannot succeed.
      const userData = await client.getUser({ skipRefresh: hasPendingTokens });
      const finalUser = await applyTransform(userData);

      setUser(finalUser);

      // Clear pending tokens on success
      if (hasPendingTokens) {
        log.info('[AuthProvider] Cookies work; discarding pending tokens');
        pendingTokens.current = null;
        await storage.clearTokens();
      } else if (!hasLocalStorageTokens) {
        await storage.clearTokens();
      }
      return finalUser;
    } catch (error: any) {
      // Handle 401 - cookies might be blocked
      if (hasStatus(error, 401) && pendingTokens.current) {
        log.info('[AuthProvider] Cookies blocked; switching to localStorage mode');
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
      if (allowRefresh && hasStatus(error, 401, 422)) {
        const refreshed = await refreshAccessToken();
        if (refreshed) {
          return fetchUserData(false);
        }
      }

      setUser(null);
      return null;
    }
  }, [client, storage, applyTransform, refreshAccessToken, setUser, log]);

  /**
   * Complete authentication with tokens from a response body. Resolves the
   * user, or null if the tokens could not load one.
   */
  const completeAuthentication = useCallback(async (
    tokens: { access_token: string; refresh_token: string },
    response?: AuthResponse
  ): Promise<TUser | null> => {
    // If using localStorage-only strategy, store tokens immediately
    // Otherwise, use pendingTokens pattern for cookie detection
    if (config.storageStrategy === 'localStorage-only') {
      await storage.setTokens(tokens.access_token, tokens.refresh_token);
    } else {
      pendingTokens.current = tokens;
    }

    setAuth(true);
    const loaded = await fetchUserData();
    if (!loaded) {
      // The tokens could not be used to load the user (rejected, or both
      // cookie and bearer modes failed).
      pendingTokens.current = null;
      setAuth(false);
      return null;
    }

    client.scheduleRefreshFromResponse({ ...(response ?? {}), ...tokens });
    return loaded;
  }, [fetchUserData, client, storage, config.storageStrategy, setAuth]);

  const raiseMfa = useCallback(async (challenge: MfaChallenge) => {
    setMfaPending(challenge);
    await hookManager.trigger('onMfaRequired', { challenge });
  }, [hookManager, setMfaPending]);

  /**
   * Finish a login whose response may or may not carry tokens in the body
   * (cookie delivery mode returns only `user` plus expiry fields), or that
   * asks for a second factor instead.
   */
  const completeFromAuthResponse = useCallback(async (
    response: AuthResponse,
    context: { source: MfaChallenge['source'] | 'mfa'; email?: string; returnTo?: string | null }
  ): Promise<SessionOutcome<TUser>> => {
    if (isMfaResponse(response) || (context.source === 'login' && isLegacyMfaLoginResponse(response))) {
      if (context.source === 'mfa') return { success: false };
      const challenge: MfaChallenge = {
        ticket: typeof response.mfa_ticket === 'string' && response.mfa_ticket ? response.mfa_ticket : null,
        source: context.source,
        email: context.email,
        message: response.message,
        returnTo: context.returnTo ?? null,
      };
      await raiseMfa(challenge);
      return { success: false, mfa: challenge };
    }

    let loaded: TUser | null;
    if (response.access_token && response.refresh_token) {
      loaded = await completeAuthentication(
        { access_token: response.access_token, refresh_token: response.refresh_token },
        response
      );
    } else {
      // Cookie mode: the backend set httpOnly cookies. Only stay
      // "authenticated" if the user actually loads.
      setAuth(true);
      loaded = await fetchUserData();
      if (!loaded) setAuth(false);
      else client.scheduleRefreshFromResponse(response);
    }
    return loaded ? { success: true, user: loaded } : { success: false };
  }, [completeAuthentication, fetchUserData, client, setAuth, raiseMfa]);

  /**
   * Turn an OAuth result (from the URL of a redirect return, or delivered
   * by a popup) into an authenticated session. Throws on failure; resolves
   * `{ success: false, mfaRequired }` when a second factor is needed.
   */
  const establishOAuthSession = useCallback(async (
    result: OAuthUrlResult,
    context: OAuthCompleteContext = {}
  ): Promise<OAuthPopupResult> => {
    if (result.kind === 'error') {
      throw new AuthError(result.error, { code: result.error });
    }
    // Same as login(): drop any previous session's stored tokens first.
    await storage.clearTokens();
    pendingTokens.current = null;

    if (result.kind === 'mfa') {
      const challenge: MfaChallenge = { ticket: result.ticket, source: 'oauth', returnTo: context.returnTo ?? null };
      await raiseMfa(challenge);
      return { success: false, mfaRequired: true, mfaTicket: result.ticket };
    }

    let outcome: SessionOutcome<TUser>;
    if (result.kind === 'tokens') {
      const loaded = await completeAuthentication({ access_token: result.access_token, refresh_token: result.refresh_token });
      outcome = loaded ? { success: true, user: loaded } : { success: false };
    } else if (result.kind === 'code') {
      // exchangeOAuthCode dedupes by code, so StrictMode double effects or
      // a popup/redirect race never spend the single-use code twice.
      const response = await client.exchangeOAuthCode(result.code);
      outcome = await completeFromAuthResponse(response, { source: 'oauth', returnTo: context.returnTo });
    } else {
      // Cookie-only delivery: nothing in the URL, cookies already set.
      outcome = await completeFromAuthResponse({}, { source: 'oauth', returnTo: context.returnTo });
    }

    if (!outcome.success) {
      if (outcome.mfa) {
        return { success: false, mfaRequired: true, mfaTicket: outcome.mfa.ticket ?? undefined };
      }
      throw new AuthError('oauth_session_failed', { code: 'oauth_session_failed' });
    }
    setOAuthError(null);
    setMfaPending(null);
    broadcast(loginKey);
    return { success: true };
  }, [client, storage, completeAuthentication, completeFromAuthResponse, raiseMfa, setMfaPending, broadcast, loginKey]);

  /**
   * Check authentication status
   */
  const checkAuth = useCallback(async (): Promise<void> => {
    const endSession = async () => {
      const had = isAuthRef.current;
      setAuth(false);
      setUser(null);
      await storage.clearTokens();
      if (had) await notifyLogout('expired');
    };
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
          log.debug('[AuthProvider] Access token missing but refresh exists, attempting refresh...');
          const refreshed = await refreshAccessToken();
          if (!refreshed) {
            const failure = client.getLastRefreshFailure();
            if (failure === 'network' || failure === 'server') {
              // Transient: keep the refresh token for the next attempt.
              log.info('[AuthProvider] Refresh failed transiently, keeping stored tokens');
              setLoading(false);
              return;
            }
            log.debug('[AuthProvider] Refresh failed, logging out');
            await endSession();
            setLoading(false);
            return;
          }
        }
      }

      const status = await client.checkAuthDetailed();

      if (status.authenticated) {
        setAuth(true);
        const loaded = await fetchUserData();
        if (loaded) await client.ensureRefreshScheduled();
        return;
      }

      // check-auth already tried a refresh after its 401 (anonymous
      // visitors used to pay for two /token/refresh calls per page load).
      let refreshed = false;
      if (!status.refreshAttempted) {
        log.debug('[AuthProvider] checkAuth failed, attempting token refresh...');
        refreshed = await refreshAccessToken();
      }
      if (refreshed) {
        setAuth(true);
        const loaded = await fetchUserData();
        if (loaded) await client.ensureRefreshScheduled();
        return;
      }

      const failure = client.getLastRefreshFailure();
      if (failure === 'network' || failure === 'server') {
        // Transient (offline, backend restarting): keep stored tokens
        // and current state so the session survives; a later check or
        // request will recover it.
        log.info('[AuthProvider] Token refresh failed transiently, keeping session');
      } else {
        await endSession();
      }
    } catch (error) {
      log.error('[AuthProvider] checkAuth error:', error);
      setAuth(false);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [client, storage, fetchUserData, refreshAccessToken, setAuth, setUser, notifyLogout, log]);

  /**
   * Scheduling lifecycle. dispose() on unmount (and when the client is
   * replaced) stops the proactive refresh chain for good: an in-flight
   * refresh landing later no longer re-arms a timer on a dead provider.
   * activate() undoes the StrictMode mount-time cleanup.
   */
  useEffect(() => {
    client.activate();
    return () => {
      log.debug('[AuthProvider] Disposing client (unmount or config change)');
      client.dispose();
      activePopup.current?.abort('popup_cancelled');
      activePopup.current = null;
    };
  }, [client, log]);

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

    const taken = takeOAuthRedirectResult(log);
    // Expired popup results left behind by an earlier attempt.
    gcStoredOAuthResults();

    // If <OAuthCallback /> on this page already processed a popup return,
    // do not run checkAuth(): this window is about to close and calling
    // /check-auth or /user/@me (and clearing tokens on 401) can race and
    // wipe the opener's freshly written localStorage tokens.
    if (getOAuthGlobalState().lastCallback?.mode === 'popup') {
      setLoading(false);
      onReadyRef.current?.();
      return;
    }

    (async () => {
      if (taken) {
        try {
          const outcome = await establishOAuthSession(taken.result, { returnTo: taken.returnTo });
          const handledByCallback = getOAuthGlobalState().pendingRedirect?.navigationHandled === true;
          if (outcome.success && taken.returnTo && !handledByCallback) {
            navigateAfterLogin(taken.returnTo);
          }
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

      onReadyRef.current?.();
    })();
  }, [establishOAuthSession, checkAuth, hookManager, navigateAfterLogin, log]);

  /**
   * Re-validate auth when the tab regains visibility.
   *
   * The proactive refresh schedule is a setTimeout chain; browsers throttle
   * or suspend timers in a backgrounded tab and an OS sleep stops JS
   * entirely, so a tab left idle can come back with an access token that
   * expired long ago. checkAuth() does a cheap "am I still logged in"
   * check and only refreshes if that fails.
   *
   * Skipped while `navigator.onLine` is false, so a tab waking with no
   * network yet is not read as "session expired". `isRevalidatingOnFocus`
   * is a ref so it survives this effect re-subscribing mid-flight.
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
   * Login. `success` is true only once a session exists.
   */
  const login = useCallback(async (email: string, password: string): Promise<AuthActionResult<TUser>> => {
    try {
      await hookManager.trigger('beforeLogin', { email });

      await storage.clearTokens();
      pendingTokens.current = null;
      setMfaPending(null);

      const response = await client.login(email, password);
      const outcome = await completeFromAuthResponse(response, { source: 'login', email });

      if (!outcome.success) {
        if (outcome.mfa) {
          return { success: false, mfaRequired: true, mfaTicket: outcome.mfa.ticket ?? undefined, message: response.message };
        }
        const error = new AuthError('Could not establish a session. Check that cookies are allowed and try again.', {
          code: 'session_not_established',
        });
        await hookManager.trigger('onLoginError', { email, error });
        return { success: false, error: error.message, code: 'session_not_established' };
      }

      await hookManager.trigger('afterLogin', { user: outcome.user, tokens: response, method: 'password' });
      broadcast(loginKey);

      return { success: true, user: outcome.user, message: response.message };
    } catch (error: any) {
      await hookManager.trigger('onLoginError', { email, error });
      setAuth(false);
      return { success: false, error: error?.message, code: error?.code ?? undefined, status: error?.status };
    }
  }, [client, storage, hookManager, completeFromAuthResponse, setAuth, setMfaPending, broadcast, loginKey]);

  /**
   * Signup. `success` is true only once a session exists; `accountCreated`
   * is true whenever the server accepted the registration.
   */
  const signup = useCallback(async (credentials: any): Promise<SignupResult<TUser>> => {
    try {
      await hookManager.trigger('beforeSignup', credentials);

      await storage.clearTokens();
      pendingTokens.current = null;
      setMfaPending(null);

      const response = await client.signup(credentials);
      const outcome = await completeFromAuthResponse(response, { source: 'signup', email: credentials?.email });

      if (!outcome.success) {
        if (outcome.mfa) {
          return {
            success: false,
            accountCreated: true,
            mfaRequired: true,
            mfaTicket: outcome.mfa.ticket ?? undefined,
            message: response.message,
          };
        }
        return {
          success: false,
          accountCreated: true,
          error: 'Account created, but no session was established. Please sign in.',
          code: 'session_not_established',
          message: response.message,
        };
      }

      await hookManager.trigger('afterSignup', { user: outcome.user, tokens: response });
      broadcast(loginKey);

      return { success: true, accountCreated: true, user: outcome.user, message: response.message };
    } catch (error: any) {
      await hookManager.trigger('onSignupError', { email: credentials?.email, error });
      setAuth(false);
      return { success: false, accountCreated: false, error: error?.message, code: error?.code ?? undefined, status: error?.status };
    }
  }, [client, storage, hookManager, completeFromAuthResponse, setAuth, setMfaPending, broadcast, loginKey]);

  /**
   * Drop every piece of local session state: React state, pending tokens,
   * the refresh timer, any in-flight refresh (its result is discarded,
   * see AuthClient.cleanup) and stored tokens. cleanup() runs BEFORE
   * clearTokens() so a refresh landing in between cannot write tokens back.
   */
  const resetLocalSession = useCallback(async () => {
    setAuth(false);
    setUser(null);
    setMfaPending(null);
    pendingTokens.current = null;
    await client.cleanup();
    await storage.clearTokens();
  }, [client, storage, setAuth, setUser, setMfaPending]);

  /**
   * Logout. Local state is cleared whether or not the server call
   * succeeds.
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
    broadcast(logoutKey);

    if (failure) {
      await hookManager.trigger('onLogoutError', { error: failure });
      await notifyLogout('local');
      return { success: false, error: failure?.message };
    }
    await hookManager.trigger('afterLogout', { source: 'local' });
    await notifyLogout('local');
    return { success: true };
  }, [client, hookManager, resetLocalSession, broadcast, logoutKey, notifyLogout]);

  /**
   * Cross-tab session events.
   *
   * Logout in another tab: drop this tab's session too, without calling
   * the server again (the other tab already did) and without touching
   * storage (already cleared, and this tab must not race a fresh login).
   * afterLogout and onLogout fire with source 'remote'.
   *
   * Login in another tab: re-check, so this tab picks up the new session
   * (or the new account).
   */
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const onStorage = (event: StorageEvent) => {
      if (!event.newValue) return;
      if (event.key === logoutKey) {
        const had = isAuthRef.current || userRef.current !== null;
        setAuth(false);
        setUser(null);
        setMfaPending(null);
        pendingTokens.current = null;
        void client.cleanup();
        if (had) {
          void (async () => {
            await hookManager.trigger('afterLogout', { source: 'remote' });
            await notifyLogout('remote');
          })();
        }
      } else if (event.key === loginKey) {
        if (isRecheckingForOtherTab.current) return;
        isRecheckingForOtherTab.current = true;
        checkAuth().finally(() => {
          isRecheckingForOtherTab.current = false;
        });
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [client, hookManager, checkAuth, logoutKey, loginKey, setAuth, setUser, setMfaPending, notifyLogout]);

  /**
   * Refresh user data
   */
  const refreshUser = useCallback(async (): Promise<TUser | null> => {
    try {
      const userData = await client.getUser();
      const finalUser = await applyTransform(userData);
      setUser(finalUser);
      return finalUser;
    } catch (error) {
      log.error('[AuthProvider] refreshUser error:', error);
      return null;
    }
  }, [client, applyTransform, setUser, log]);

  /**
   * Update user
   */
  const updateUser = useCallback(async (userData: Partial<TUser>) => {
    try {
      await hookManager.trigger('beforeUserUpdate', { data: userData });

      const updatedUser = await client.updateUser(userData as any);
      setUser(updatedUser);

      await hookManager.trigger('afterUserUpdate', { user: updatedUser });

      return { success: true, user: updatedUser as Partial<TUser> };
    } catch (error: any) {
      await hookManager.trigger('onUserUpdateError', { error });
      return { success: false, error: error.message };
    }
  }, [client, hookManager, setUser]);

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
   * Full-page OAuth redirect (browser only).
   *
   * A fresh nonce goes on the redirect_uri and is remembered in this tab's
   * sessionStorage; on return the result is accepted only if the nonce
   * matches (see takeOAuthRedirectResult). The login lands on this
   * origin's root; `returnTo` is navigated to once it completes.
   *
   * The browser navigates top-level to the backend's /login/<provider>, so
   * the backend can bind the OAuth state to a first-party cookie.
   */
  const startRedirectLogin = useCallback((provider: OAuthProvider, options: OAuthRedirectOptions = {}) => {
    if (typeof window === 'undefined' || typeof window.location === 'undefined') {
      log.error('[AuthProvider] OAuth login is only available in browser environments');
      return;
    }

    let returnTo: string | null = null;
    if (options.returnTo !== undefined) {
      returnTo = sanitizeReturnTo(options.returnTo);
      if (!returnTo) log.warn('[AuthProvider] Ignoring returnTo that is not a same-origin relative path:', options.returnTo);
    }

    const nonce = generateOAuthNonce();
    if (!rememberOAuthRedirect({ nonce, at: Date.now(), provider: String(provider), returnTo })) {
      // Without the pending nonce the result could not be verified on
      // return and would be rejected, so fail now instead of after a
      // round trip through the provider.
      log.error('[AuthProvider] sessionStorage is unavailable; cannot start a verifiable OAuth redirect');
      setOAuthError('oauth_storage_unavailable');
      return;
    }

    const redirectUri = withNonce(`${window.location.origin}/`, nonce);
    const url = client.getOAuthUrl(provider, redirectUri, options.params);
    window.location.href = url;
  }, [client, log]);

  const loginWithProvider = useCallback(
    (provider: OAuthProvider, options?: OAuthRedirectOptions) => startRedirectLogin(provider, options),
    [startRedirectLogin]
  );

  /**
   * Google OAuth login (browser only, full-page redirect)
   */
  const googleLogin = useCallback(
    (redirectPath?: string) => startRedirectLogin('google', { returnTo: redirectPath }),
    [startRedirectLogin]
  );

  /**
   * Microsoft OAuth login (browser only, full-page redirect)
   */
  const microsoftLogin = useCallback(
    (redirectPath?: string) => startRedirectLogin('microsoft', { returnTo: redirectPath }),
    [startRedirectLogin]
  );

  /**
   * Open OAuth in a popup window. Resolves when the popup's callback page
   * (completeOAuthPopup / <OAuthCallback />, or a legacy hand-written page
   * that posts { type: 'oauth-tokens', ... }) reports back.
   *
   * A fresh nonce is appended to the callback URL as `oauth_nonce`; the
   * backend preserves it, and the callback page echoes it on every channel
   * so this opener can still receive the result when Google/Microsoft COOP
   * has nulled `window.opener` in the popup.
   *
   * One attempt at a time: the popup window is reused by name, so starting
   * a new attempt resolves the previous one with 'popup_superseded'.
   *
   * If the popup is blocked this falls back to a full-page redirect that
   * returns to the current page, with the same params.
   */
  const oauthLoginPopup = useCallback(async (
    provider: OAuthProvider,
    options: OAuthPopupOptions = {}
  ): Promise<OAuthPopupResult> => {
    const { callbackPath = '/auth/oauth-callback', params, fallbackToRedirect = true } = options;
    if (typeof window === 'undefined' || typeof window.open !== 'function' || typeof window.location === 'undefined') {
      log.error('[AuthProvider] OAuth popup login is only available in browser environments');
      return { success: false, error: 'unsupported_environment' };
    }

    activePopup.current?.abort('popup_superseded');
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activePopup.current = controller;
    const release = () => {
      if (activePopup.current === controller) activePopup.current = null;
    };

    const nonce = generateOAuthNonce();
    gcStoredOAuthResults();
    const callbackUrl = `${window.location.origin}${withNonce(callbackPath, nonce)}`;
    const url = client.getOAuthUrl(provider, callbackUrl, params);

    const width = 500;
    const height = 650;
    const left = window.screenX + (window.outerWidth - width) / 2;
    const top = window.screenY + (window.outerHeight - height) / 2;
    const features = `popup=yes,width=${width},height=${height},left=${left},top=${top},scrollbars=yes,resizable=yes`;

    const popup = window.open(url, 'oauth_popup', features);

    if (!popup || popup.closed) {
      release();
      if (fallbackToRedirect) {
        log.warn('[AuthProvider] Popup blocked, falling back to redirect');
        // Land back where the user started; the callback page may be a
        // popup-only page (a hand-written one closes itself), so it is not
        // reused as the redirect target.
        startRedirectLogin(provider, { returnTo: currentPath(), params });
      }
      return { success: false, error: 'popup_blocked' };
    }

    try {
      popup.focus();
    } catch {
      // Ignore.
    }

    try {
      // The "wait for result / closed / timeout" mechanic lives in
      // waitForPopupResult (src/core) so it is unit-tested without React.
      return await waitForPopupResult({
        popup,
        expectedOrigin: window.location.origin,
        messageType: OAUTH_MESSAGE_TYPE,
        nonce,
        signal: controller?.signal,
        onTokens: (tokens) => establishOAuthSession({ kind: 'tokens', ...tokens }),
        onCode: (code) => establishOAuthSession({ kind: 'code', code }),
        onCookieSession: () => establishOAuthSession({ kind: 'none' }),
        onMfa: async (ticket) => {
          await establishOAuthSession({ kind: 'mfa', ticket });
        },
      });
    } finally {
      release();
    }
  }, [client, establishOAuthSession, startRedirectLogin, log]);

  const loginWithProviderPopup = useCallback(
    (provider: OAuthProvider, options?: OAuthPopupOptions) => oauthLoginPopup(provider, options),
    [oauthLoginPopup]
  );

  const googleLoginPopup = useCallback(
    (callbackPath?: string, customParams?: Record<string, string>) =>
      oauthLoginPopup('google', { callbackPath, params: customParams }),
    [oauthLoginPopup]
  );

  const microsoftLoginPopup = useCallback(
    (callbackPath?: string, customParams?: Record<string, string>) =>
      oauthLoginPopup('microsoft', { callbackPath, params: customParams }),
    [oauthLoginPopup]
  );

  /**
   * Get access token for making authenticated API calls
   */
  const getAccessToken = useCallback(async (options?: { forceRefresh?: boolean }) => {
    return client.getAccessToken(options);
  }, [client]);

  const requestPasswordReset = useCallback(async (email: string) => {
    return client.requestPasswordReset(email);
  }, [client]);

  const resetPassword = useCallback(async (token: string, newPassword: string) => {
    return client.resetPassword(token, newPassword);
  }, [client]);

  const resendVerificationEmail = useCallback(async () => {
    return client.resendVerificationEmail();
  }, [client]);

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

      let finalUser: TUser | null | undefined;
      if (response.access_token && response.refresh_token) {
        // The stored tokens are bound to the OLD email. Drop them first (as
        // login() does), or the cookie probe in completeAuthentication sends
        // the stale bearer token, gets rejected, and the re-issued tokens are
        // discarded: a localStorage-mode user ends up with isAuthenticated
        // false and a dead session.
        await storage.clearTokens();
        pendingTokens.current = null;
        finalUser = await completeAuthentication(
          { access_token: response.access_token, refresh_token: response.refresh_token },
          response
        );
      } else if (response.user) {
        finalUser = response.user as TUser;
        setUser(finalUser);
      } else {
        finalUser = await refreshUser();
      }

      await hookManager.trigger('afterUserUpdate', { user: finalUser ?? response.user });

      return { success: true, message: response.message, user: (finalUser ?? response.user) as TUser | undefined };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }, [client, storage, completeAuthentication, refreshUser, hookManager, setUser]);

  /**
   * Delete the authenticated user's account, then clear local session.
   */
  const deleteAccount = useCallback(async (password?: string) => {
    try {
      const result = await client.deleteAccount(password);

      await resetLocalSession();
      broadcast(logoutKey);
      await notifyLogout('local');

      return { success: true, message: result.message };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  }, [client, resetLocalSession, broadcast, logoutKey, notifyLogout]);

  const clearOAuthError = useCallback(() => setOAuthError(null), []);

  const getOAuthProviders = useCallback(() => client.getOAuthProviders(), [client]);

  const cancelMfa = useCallback(() => setMfaPending(null), [setMfaPending]);

  /**
   * Answer an MFA challenge.
   *
   * verifyMfa(code) uses the pending challenge's ticket (and, for 0.2.x
   * servers without tickets, its email) and never throws.
   * verifyMfa(email, code) is the 1.2.x form: it resolves with the raw
   * server response and throws on failure.
   *
   * Both complete the session through the same path as login(), so cookie
   * delivery works (1.2.x only finished when tokens were in the body).
   */
  const verifyMfa = useCallback(async (codeOrEmail: string, legacyCode?: string): Promise<any> => {
    const legacy = legacyCode !== undefined;
    const challenge = mfaRef.current;
    const code = legacy ? legacyCode! : codeOrEmail;
    const email = legacy ? codeOrEmail : challenge?.email;

    let response: AuthResponse;
    try {
      response = await client.verifyMfa({ token: code, mfaTicket: challenge?.ticket ?? null, email });
    } catch (error: any) {
      if (legacy) throw error;
      return { success: false, error: error?.message, code: error?.code ?? undefined, status: error?.status };
    }

    const outcome = await completeFromAuthResponse(response, { source: 'mfa' });
    if (outcome.success) {
      setMfaPending(null);
      // OAuth logins never fired afterLogin (unchanged), so an OAuth MFA
      // completion does not either.
      if (challenge?.source !== 'oauth') {
        await hookManager.trigger('afterLogin', { user: outcome.user, tokens: response, method: 'mfa' });
      }
      broadcast(loginKey);
      if (challenge?.returnTo) navigateAfterLogin(challenge.returnTo);
    }

    if (legacy) return response;
    if (outcome.success) return { success: true, user: outcome.user, message: response.message };
    return {
      success: false,
      error: 'Could not establish a session. Check that cookies are allowed and try again.',
      code: 'session_not_established',
    };
  }, [client, completeFromAuthResponse, setMfaPending, hookManager, broadcast, loginKey, navigateAfterLogin]) as VerifyMfaFn<TUser>;

  // Expose resolved config so child hooks (useSessions, useAuditLogs, useAdmin) can derive URLs
  const resolvedConfig = useMemo(() => client.getConfig(), [client]);

  const contextValue = useMemo<AuthContextValue<TUser>>(() => ({
    isAuthenticated,
    loading,
    isRefreshingToken,
    user,
    mfaPending,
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
    cancelMfa,
    googleLogin,
    microsoftLogin,
    googleLoginPopup,
    microsoftLoginPopup,
    loginWithProvider,
    loginWithProviderPopup,
    checkAuth,
    getAccessToken,
    oauthError,
    clearOAuthError,
    getOAuthProviders,
  }), [
    isAuthenticated, loading, isRefreshingToken, user, mfaPending, resolvedConfig, login, signup, logout,
    refreshUser, refreshAccessToken, updateUser, updatePassword, requestPasswordReset, resetPassword,
    resendVerificationEmail, uploadProfilePicture, changeEmail, deleteAccount, verifyMfa, cancelMfa,
    googleLogin, microsoftLogin, googleLoginPopup, microsoftLoginPopup, loginWithProvider,
    loginWithProviderPopup, checkAuth, getAccessToken, oauthError, clearOAuthError, getOAuthProviders,
  ]);

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  );
}

export default AuthProvider;
