/**
 * AuthClient - Core authentication API client
 * Framework-agnostic, can be used in any JavaScript environment
 */

import type {
  AuthConfig,
  LoginCredentials,
  SignupCredentials,
  AuthResponse,
  User,
  AuthTokens,
  UpdateUserData,
  AuthEndpoints,
  OAuthProvidersResponse,
  OAuthProvider,
} from './types';
import { TokenStorage, namespacedKey } from './TokenStorage';
import { getOAuthGlobalState } from './oauthChannel';
import { AuthError } from './errors';
import { createLogger, redactBody, type ResolvedLogger } from './logger';

/** Largest delay setTimeout honours. Anything bigger fires after ~1 ms in every engine. */
export const MAX_TIMEOUT_MS = 2_147_483_647;

/** Clamp a timer delay into [0, MAX_TIMEOUT_MS]. */
export function clampTimeout(ms: number): number {
  if (!Number.isFinite(ms)) return MAX_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(0, ms));
}

/** What checkAuthDetailed() found. */
export interface CheckAuthResult {
  authenticated: boolean;
  /** True if the check already tried a token refresh (after a 401), so callers need not try again. */
  refreshAttempted: boolean;
}

/** Arguments for verifyMfa (object form). */
export interface VerifyMfaInput {
  /** The code the user typed. */
  token: string;
  /** Ticket from the MFA challenge (flask-headless-auth >= 0.3.0). */
  mfaTicket?: string | null;
  /** Email of the account; only needed by servers without tickets (0.2.x). */
  email?: string;
}

/**
 * Why the most recent refresh attempt failed. Only 'rejected' means the
 * backend actually refused the refresh token (tokens are cleared); the
 * other outcomes are transient and keep stored tokens so a later attempt
 * can still succeed.
 */
export type RefreshFailureReason = 'rejected' | 'no_refresh_token' | 'network' | 'server' | 'superseded';

/**
 * Default API endpoints
 */
const DEFAULT_ENDPOINTS: Required<AuthEndpoints> = {
  login: '/login',
  logout: '/logout',
  signup: '/register',
  checkAuth: '/check-auth',
  userMe: '/user/@me',
  tokenRefresh: '/token/refresh',
  updateUser: '/update_user',
  updatePassword: '/update_user',
  googleLogin: '/login/google',
  microsoftLogin: '/login/microsoft',
  requestPasswordReset: '/request-password-reset',
  resetPassword: '/reset-password',
  resendVerification: '/resend-verification-email',
  uploadProfilePicture: '/upload-profile-picture',
  verifyMfa: '/verify-mfa',
  changeEmail: '/change-email',
  deleteAccount: '/delete-account',
  oauthExchange: '/oauth/exchange',
  oauthProviders: '/oauth/providers',
  oauthLogin: '/login/{provider}',
};

/**
 * Main authentication client. `TUser` types what getUser()/updateUser()
 * return; it defaults to the library's User shape.
 */
export class AuthClient<TUser = User> {
  private config: Required<AuthConfig>;
  private storage: TokenStorage;
  private endpoints: Required<AuthEndpoints>;
  private log: ResolvedLogger;
  // Proactive scheduling stops for good once the owner is gone (AuthProvider
  // unmounted, or rebuilt this client for a new config). Unlike
  // sessionGeneration this does not discard an in-flight refresh's tokens:
  // they are valid, and the next client reads them from storage.
  private active = true;
  private refreshLockKey: string;
  private refreshResultKey: string;
  private refreshPromise: Promise<boolean> | null = null;
  private refreshTimeoutId: ReturnType<typeof setTimeout> | null = null;
  // Bumped by cleanup() (logout, account deletion). A refresh that was
  // already in flight when the session ended compares against this after
  // its network round-trip and discards its result instead of writing
  // fresh tokens back into storage, which would silently log the user
  // back in on the next page load.
  private sessionGeneration = 0;
  private lastRefreshFailure: RefreshFailureReason | null = null;

  // Cross-tab refresh coordination. `refreshPromise` above only dedupes
  // concurrent calls WITHIN one AuthClient instance - each browser tab
  // gets its own instance (see AuthProvider's useMemo), so two tabs whose
  // JWTs happen to expire around the same moment can each independently
  // decide to POST tokenRefresh at once. Depending on the backend's
  // refresh-token semantics (single-use rotation with the old token
  // blacklisted, vs. reusable until expiry) the loser can get a 401 and
  // be treated as "session expired" by its tab even though the winner's
  // tab is still validly logged in. This uses a localStorage-based lock
  // (not BroadcastChannel, for broader/older browser support and because
  // this file already assumes localStorage may be present via
  // TokenStorage) so a tab that sees another tab mid-refresh waits for it
  // instead of racing it.
  private readonly instanceId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  private static readonly REFRESH_LOCK_KEY = '__auth_refresh_lock__';
  // Written by the lock holder right before it releases the lock, so a
  // waiting tab learns whether the refresh actually worked instead of
  // assuming it did.
  private static readonly REFRESH_RESULT_KEY = '__auth_refresh_result__';
  // Lead time before expiry for proactive refresh.
  private static readonly REFRESH_LEAD_MS = 5 * 60 * 1000;
  // Floor on the proactive-refresh delay computed in scheduleTokenRefresh.
  // The primary fix for the incident below is scheduling from the token's
  // own exp/iat claim interval (skew-immune - see scheduleTokenRefresh),
  // but this floor stays as a backstop for the exp-only branch (no iat
  // claim) and for any other bug that could feed a negative/near-zero
  // delay: a device with a skewed clock comparing a server-issued `exp`
  // against its own Date.now() sees "refreshTime - Date.now()" as already
  // negative on every single refresh, since the server always issues a
  // correctly-dated token and the skew never corrects itself - Math.max(0,
  // ...) alone let that reschedule fire again immediately, forever, bound
  // only by network round-trip time. Confirmed in production: one account
  // with a skewed clock generated ~880K token.refresh audit rows over
  // several days (up to ~4.4/sec sustained for a full day) before
  // self-resolving. The reactive 401-triggered refresh (AuthClient.request
  // and the standalone createAuthFetch helper) is entirely separate from
  // this scheduling path and still refreshes immediately when a request
  // actually needs it, regardless of this floor.
  private static readonly MIN_PROACTIVE_REFRESH_DELAY_MS = 60_000;
  // Safety valve, not a normal-case timeout: if a tab crashes/navigates
  // away mid-refresh, its lock would otherwise never clear and every
  // other tab would wait forever. A real refresh completes in well under
  // this window; it only matters when something already went wrong.
  private static readonly REFRESH_LOCK_TTL_MS = 10_000;

  constructor(config: AuthConfig, storage: TokenStorage) {
    // Apply defaults
    const apiPrefix = config.apiPrefix ?? '/api/auth';
    // Derive sibling prefixes from apiPrefix (e.g. /api/mrscribe/auth → /api/mrscribe/rbac)
    const basePrefix = apiPrefix.replace(/\/auth$/, '');

    this.config = {
      apiBaseUrl: config.apiBaseUrl,
      apiPrefix,
      storageStrategy: config.storageStrategy ?? 'cookie-first',
      tokenRefreshInterval: config.tokenRefreshInterval ?? 55 * 60 * 1000,
      enableProactiveRefresh: config.enableProactiveRefresh ?? true,
      enableGoogle: config.enableGoogle ?? false,
      enableMicrosoft: config.enableMicrosoft ?? false,
      googleClientId: config.googleClientId ?? '',
      microsoftClientId: config.microsoftClientId ?? '',
      enablePostHog: config.enablePostHog ?? false,
      posthogApiKey: config.posthogApiKey ?? '',
      rbac: config.rbac ?? { rbacPrefix: `${basePrefix}/rbac`, autoFetchPermissions: true, permissionCacheTTL: 300000 },
      admin: config.admin ?? { adminPrefix: `${basePrefix}/admin` },
      audit: config.audit ?? { auditPrefix: `${basePrefix}/audit` },
      customHeaders: config.customHeaders ?? {},
      endpoints: config.endpoints ?? {},
      debug: config.debug ?? false,
      logLevel: config.logLevel ?? 'warn',
      logger: config.logger ?? (undefined as any),
      storageNamespace: config.storageNamespace ?? '',
    };

    this.storage = storage;
    this.endpoints = { ...DEFAULT_ENDPOINTS, ...(config.endpoints ?? {}) } as Required<AuthEndpoints>;
    this.log = createLogger(this.config);
    this.refreshLockKey = namespacedKey(this.config.storageNamespace, AuthClient.REFRESH_LOCK_KEY);
    this.refreshResultKey = namespacedKey(this.config.storageNamespace, AuthClient.REFRESH_RESULT_KEY);

    this.log.debug('[AuthClient] Initialized', { apiBaseUrl: this.config.apiBaseUrl, apiPrefix: this.config.apiPrefix, storageStrategy: this.config.storageStrategy });
  }

  /** The level-filtered logger built from `logger` / `logLevel` / `debug`. */
  getLogger(): ResolvedLogger {
    return this.log;
  }

  /**
   * Build full API URL
   */
  private getUrl(endpoint: string): string {
    return `${this.config.apiBaseUrl}${this.config.apiPrefix}${endpoint}`;
  }

  /**
   * Create request headers
   */
  private async createHeaders(includeAuth: boolean = false): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.config.customHeaders,
    };

    if (includeAuth) {
      const usingLocalStorage = await this.storage.shouldUseLocalStorage();
      if (usingLocalStorage) {
        const accessToken = await this.storage.getAccessToken();
        if (accessToken) {
          headers['Authorization'] = `Bearer ${accessToken}`;
        }
      }
    }

    return headers;
  }

  /**
   * Decode JWT token to extract expiry and other claims
   */
  private decodeJWT(token: string): { exp?: number; iat?: number } | null {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return null;

      // JWT payload segments are base64url (RFC 7519), not standard base64:
      // '-'/'_' instead of '+'/'/', and no padding. atob() only accepts
      // standard base64 and throws on '-'/'_', which real flask-jwt-extended
      // tokens contain often enough (any payload of a few hundred bytes) to
      // make this fail unpredictably depending on token content - falling
      // through to the 50-minute fallback schedule below, well past a
      // 15-minute token's actual expiry.
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
      const payload = JSON.parse(atob(padded));
      return payload;
    } catch (error) {
      this.log.debug('[AuthClient] Failed to decode JWT:', error);
      return null;
    }
  }

  /**
   * Work out how long to wait before the next proactive refresh.
   *
   * Sources, best first:
   * 1. A readable JWT with exp and iat: (exp - iat) is a duration the
   *    SERVER issued, so client clock skew cannot affect it.
   * 2. `expires_in` from the token response (flask-headless-auth >= 0.3.0,
   *    every delivery mode, so this is what makes proactive refresh work in
   *    cookie mode, where no token is readable). Also a pure duration.
   * 3. A JWT with exp only, or `access_token_expires_at`: absolute server
   *    timestamps compared against this device's clock. The floor below
   *    bounds the damage of a skewed clock.
   * 4. `tokenRefreshInterval` (default 55 min) when nothing says when the
   *    token expires (older servers in cookie mode).
   *
   * Every result is floored at MIN_PROACTIVE_REFRESH_DELAY_MS and clamped
   * to setTimeout's maximum.
   */
  private computeRefreshDelay(token?: string | null, data?: AuthResponse | null): { delay: number; basis: string } {
    const lead = AuthClient.REFRESH_LEAD_MS;
    const floor = AuthClient.MIN_PROACTIVE_REFRESH_DELAY_MS;
    const payload = token ? this.decodeJWT(token) : null;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
    const expiresIn = num(data?.expires_in);
    const expiresAt = num(data?.access_token_expires_at);

    let raw: number;
    let basis: string;
    if (payload?.exp && payload?.iat) {
      raw = (payload.exp - payload.iat) * 1000 - lead;
      basis = 'jwt exp-iat';
    } else if (expiresIn !== null && expiresIn > 0) {
      raw = expiresIn * 1000 - lead;
      basis = 'expires_in';
    } else if (payload?.exp) {
      raw = payload.exp * 1000 - lead - Date.now();
      basis = 'jwt exp';
    } else if (expiresAt !== null && expiresAt > 0) {
      raw = expiresAt * 1000 - lead - Date.now();
      basis = 'access_token_expires_at';
    } else {
      raw = this.config.tokenRefreshInterval;
      basis = 'tokenRefreshInterval';
    }
    return { delay: clampTimeout(Math.max(floor, raw)), basis };
  }

  /** Arm the proactive refresh timer. No-op when disabled or the client is disposed. */
  private armRefreshTimer(delay: number, basis: string): void {
    this.clearRefreshSchedule();

    // enableProactiveRefresh: false requires every authenticated call to
    // already go through createAuthFetch/useAuthFetch's reactive
    // refresh-on-401, or AuthClient's own built-in retry (request(), used
    // by login/signup/getUser/updateUser/checkAuth/etc.) - NOT just those
    // two helpers specifically. A raw fetch/axios/SWR fetcher, an
    // EventSource/WebSocket, or a cookie-authed <img>/<a download> that
    // bypasses all of them has no retry path at all and will just fail
    // once the access token expires. Confirm this before disabling: with
    // the flag off, there's nothing left to keep an untouched session
    // artificially fresh - exactly what a server-side inactivity timeout
    // needs NOT to happen. Returning here (after clearing any existing
    // timeout above) means toggling this off also cancels an
    // already-scheduled refresh, not just future ones.
    if (!this.config.enableProactiveRefresh) {
      this.log.debug('[AuthClient] Proactive refresh disabled - relying on reactive refresh-on-401 only');
      return;
    }
    if (!this.active) {
      this.log.debug('[AuthClient] Client disposed; not scheduling proactive refresh');
      return;
    }

    this.log.debug(`[AuthClient] Scheduling token refresh in ${Math.floor(delay / 1000)}s (${basis})`);
    this.refreshTimeoutId = setTimeout(async () => {
      this.refreshTimeoutId = null;
      this.log.debug('[AuthClient] Proactive token refresh triggered');
      await this.refreshToken();
    }, clampTimeout(delay));
  }

  /**
   * Schedule token refresh based on JWT expiry
   */
  private scheduleTokenRefresh(token: string, data?: AuthResponse | null): void {
    const { delay, basis } = this.computeRefreshDelay(token, data);
    this.armRefreshTimer(delay, basis);
  }

  /**
   * Schedule the next proactive refresh from a token response (login,
   * register, refresh, /oauth/exchange, /verify-mfa). Uses the access token
   * in the body when there is one, else `expires_in` /
   * `access_token_expires_at`, else `tokenRefreshInterval`.
   */
  scheduleRefreshFromResponse(response: AuthResponse | null | undefined): void {
    const { delay, basis } = this.computeRefreshDelay(response?.access_token ?? null, response ?? null);
    this.armRefreshTimer(delay, basis);
  }

  /**
   * Persist a token response (login, signup, /verify-mfa, /oauth/exchange)
   * and schedule proactive refresh, for callers that use AuthClient without
   * `<AuthProvider>` (vanilla JS, workers, scripts, other frameworks).
   * `login()` and friends only make the request; this is the step the
   * provider performs for you.
   *
   * Body tokens are stored when the client is `localStorage-only` or not
   * running in a browser (no `document`, so no cookie jar); in a browser in
   * cookie mode the server's httpOnly cookies are the session.
   *
   * Returns `'mfa_required'` (call verifyMfa() with `response.mfa_ticket`,
   * then pass its response here), `'session'`, or `'none'` when the response
   * carries neither tokens nor a cookie-mode success.
   */
  async establishSession(response: AuthResponse | null | undefined): Promise<'session' | 'mfa_required' | 'none'> {
    if (!response) return 'none';
    if ((response as { mfa_required?: unknown }).mfa_required) return 'mfa_required';
    const hasBodyTokens = !!(response.access_token && response.refresh_token);
    const browser = typeof document !== 'undefined';
    if (hasBodyTokens && (this.config.storageStrategy === 'localStorage-only' || !browser)) {
      await this.storage.setTokens(response.access_token as string, response.refresh_token as string);
    } else if (!hasBodyTokens && !browser) {
      return 'none';
    }
    this.scheduleRefreshFromResponse(response);
    return 'session';
  }

  /**
   * Make sure a proactive refresh is scheduled for an existing session
   * (page load in cookie mode, where nothing was scheduled yet). Uses the
   * stored token in localStorage mode, else `tokenRefreshInterval`. Does
   * nothing if a timer is already armed.
   */
  async ensureRefreshScheduled(): Promise<void> {
    if (this.refreshTimeoutId !== null || !this.config.enableProactiveRefresh || !this.active) return;
    let token: string | null = null;
    try {
      if (await this.storage.shouldUseLocalStorage()) token = await this.storage.getAccessToken();
    } catch {
      token = null;
    }
    if (this.refreshTimeoutId !== null) return;
    this.scheduleTokenRefresh(token ?? '', null);
  }

  /** True while a proactive refresh timer is armed. */
  hasRefreshScheduled(): boolean {
    return this.refreshTimeoutId !== null;
  }

  /**
   * Clear refresh schedule
   */
  clearRefreshSchedule(): void {
    if (this.refreshTimeoutId) {
      clearTimeout(this.refreshTimeoutId);
      this.refreshTimeoutId = null;
    }
  }

  /**
   * Try to take the cross-tab refresh lock. Returns true if this tab now
   * holds it (proceed with the actual refresh), false if another tab
   * already holds a non-stale lock (wait on it instead - see
   * waitForOtherTabRefresh). Fails OPEN (returns true) whenever
   * localStorage isn't usable - SSR, React Native, privacy modes that
   * block storage, etc. - so environments without cross-tab risk (or
   * without the means to coordinate at all) get exactly today's
   * single-tab-safe behavior, never worse.
   */
  private acquireRefreshLock(): boolean {
    if (typeof window === 'undefined') return true;
    try {
      // The `.localStorage` property read itself, not just the methods
      // called on it, can throw in some environments (a sandboxed iframe
      // without allow-same-origin, certain legacy private-browsing
      // modes) - reading it inside this try, not in a guard above it,
      // is what keeps this failing open in those cases too.
      if (!window.localStorage) return true;
      const raw = window.localStorage.getItem(this.refreshLockKey);
      if (raw) {
        const existing = JSON.parse(raw) as { id: string; ts: number };
        if (Date.now() - existing.ts < AuthClient.REFRESH_LOCK_TTL_MS) {
          return false;
        }
        // Stale lock from a crashed/navigated-away tab - fine to take over.
      }

      const mine = { id: this.instanceId, ts: Date.now() };
      window.localStorage.setItem(this.refreshLockKey, JSON.stringify(mine));

      // localStorage has no atomic compare-and-set, so two tabs writing in
      // the same instant would both believe they'd won (last write simply
      // wins silently). Re-reading right after writing can't make this
      // fully atomic either, but it narrows the race from "whenever both
      // tabs' refresh timers/401s happen to land close together" (the bug
      // this fix exists for) down to "the same microsecond" - and even in
      // that residual case, the outcome is no worse than before this fix
      // existed (both tabs proceed).
      const confirm = window.localStorage.getItem(this.refreshLockKey);
      return confirm === JSON.stringify(mine);
    } catch {
      return true;
    }
  }

  /**
   * Release the cross-tab refresh lock, but only if this tab still holds
   * it (never clear a lock some other tab has since taken, e.g. after
   * this one's lock went stale and was overtaken). Before releasing, the
   * outcome is published so waiting tabs can verify it.
   */
  private releaseRefreshLock(outcome?: { ok: boolean; reason: RefreshFailureReason | null }): void {
    if (typeof window === 'undefined') return;
    try {
      // See the matching comment in acquireRefreshLock - the property
      // read itself belongs inside the try, not guarded above it.
      if (!window.localStorage) return;
      const raw = window.localStorage.getItem(this.refreshLockKey);
      if (!raw) return;
      const existing = JSON.parse(raw) as { id: string; ts: number };
      if (existing.id === this.instanceId) {
        if (outcome) {
          window.localStorage.setItem(
            this.refreshResultKey,
            JSON.stringify({ id: this.instanceId, at: Date.now(), ok: outcome.ok, reason: outcome.reason })
          );
        }
        window.localStorage.removeItem(this.refreshLockKey);
      }
    } catch {
      // Best-effort - a leftover lock just falls back to the TTL above.
    }
  }

  /** The outcome another tab published for a refresh that finished at or after `since`. */
  private readPublishedRefreshResult(since: number): { ok: boolean; reason: RefreshFailureReason | null } | null {
    try {
      if (typeof window === 'undefined' || !window.localStorage) return null;
      const raw = window.localStorage.getItem(this.refreshResultKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { id?: string; at?: number; ok?: boolean; reason?: RefreshFailureReason | null };
      if (typeof parsed.at !== 'number' || parsed.at < since || typeof parsed.ok !== 'boolean') return null;
      if (parsed.id === this.instanceId) return null;
      return { ok: parsed.ok, reason: parsed.reason ?? null };
    } catch {
      return null;
    }
  }

  /**
   * Wait for another tab's in-flight refresh to finish, instead of
   * starting a redundant/racing one of our own. Resolves once the other
   * tab's lock clears (or the TTL safety valve fires); the caller then
   * verifies the outcome (see refreshToken).
   */
  private waitForOtherTabRefresh(): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      let timeoutId: ReturnType<typeof setTimeout>;
      let pollId: ReturnType<typeof setInterval>;
      const lockKey = this.refreshLockKey;

      const finish = () => {
        if (settled) return;
        settled = true;
        window.removeEventListener('storage', onStorage);
        clearTimeout(timeoutId);
        clearInterval(pollId);
        resolve();
      };

      // `storage` events fire only in OTHER tabs/windows, never the tab
      // that made the change - exactly the cross-tab-only signal wanted
      // here, with no risk of a tab reacting to its own write.
      const onStorage = (event: StorageEvent) => {
        if (event.key === lockKey && event.newValue === null) {
          finish();
        }
      };
      window.addEventListener('storage', onStorage);

      // The other tab can release its lock between our failed acquire and
      // the listener above being attached, and some browsers drop storage
      // events entirely; without this poll that case waited the full TTL.
      pollId = setInterval(() => {
        try {
          const raw = window.localStorage.getItem(lockKey);
          if (!raw) {
            finish();
            return;
          }
          const existing = JSON.parse(raw) as { ts: number };
          if (Date.now() - existing.ts >= AuthClient.REFRESH_LOCK_TTL_MS) finish();
        } catch {
          finish();
        }
      }, 200);

      timeoutId = setTimeout(finish, AuthClient.REFRESH_LOCK_TTL_MS);
    });
  }

  /**
   * Make authenticated request with automatic 401 retry
   */
  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
    includeAuth: boolean = false,
    retryOn401: boolean = true,
    onRefreshAttempt?: () => void
  ): Promise<T> {
    const url = this.getUrl(endpoint);
    const headers = await this.createHeaders(includeAuth);

    if (this.log.enabled('debug')) {
      // Never log the raw options: login/signup/update bodies carry passwords.
      this.log.debug('[AuthClient] Request:', options.method ?? 'GET', url, redactBody(options.body));
    }

    const response = await fetch(url, {
      ...options,
      headers: {
        ...headers,
        ...options.headers,
      },
      credentials: 'include', // Always include cookies
    });

    // Handle 401 - token might be corrupted/expired
    if (response.status === 401 && includeAuth && retryOn401) {
      this.log.debug('[AuthClient] Got 401, token may be corrupted/expired. Attempting refresh...');
      onRefreshAttempt?.();
      const refreshed = await this.refreshToken();

      if (refreshed) {
        this.log.debug('[AuthClient] Refresh successful, retrying original request');
        // Retry the original request (but don't retry again to avoid infinite loop)
        return this.request<T>(endpoint, options, includeAuth, false);
      }
      // Refresh failed. _performRefresh already cleared stored tokens if
      // (and only if) the backend rejected the refresh token; a network
      // blip or 5xx during refresh must not wipe a still-valid session.
      this.log.debug('[AuthClient] Refresh failed:', this.lastRefreshFailure);
      const body = await response.json().catch(() => ({}));
      const base = AuthError.fromResponse(401, body);
      throw new AuthError('Authentication failed (401): Invalid or expired token', {
        status: 401,
        code: base.code ?? 'session_expired',
        details: body,
      });
    }

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw AuthError.fromResponse(response.status, errorData);
    }

    return response.json();
  }

  /**
   * Login with email and password. An MFA account answers with
   * `{ mfa_required: true, mfa_ticket }` and no session; see verifyMfa().
   */
  async login(email: string, password: string): Promise<AuthResponse> {
    return this.request<AuthResponse>(
      this.endpoints.login,
      {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      }
    );
  }

  /**
   * Signup new user
   */
  async signup(credentials: SignupCredentials): Promise<AuthResponse> {
    return this.request<AuthResponse>(
      this.endpoints.signup,
      {
        method: 'POST',
        body: JSON.stringify(credentials),
      }
    );
  }

  /**
   * Logout current user
   */
  async logout(): Promise<void> {
    await this.request(
      this.endpoints.logout,
      {
        method: 'POST',
      },
      true // Include auth
    );

    await this.storage.clearTokens();
  }

  /**
   * Check authentication status
   */
  async checkAuth(): Promise<boolean> {
    return (await this.checkAuthDetailed()).authenticated;
  }

  /**
   * Like checkAuth(), but also says whether a refresh was already tried
   * (check-auth answered 401), so a caller does not refresh a second time.
   * Expiry fields in the response, if the server sends them, reschedule
   * proactive refresh.
   */
  async checkAuthDetailed(): Promise<CheckAuthResult> {
    let refreshAttempted = false;
    try {
      const response = await this.request<AuthResponse & { authenticated?: boolean }>(
        this.endpoints.checkAuth,
        { method: 'GET' },
        true,
        true,
        () => {
          refreshAttempted = true;
        }
      );
      const authenticated = response.authenticated ?? true;
      if (authenticated && (response.expires_in !== undefined || response.access_token_expires_at !== undefined)) {
        this.scheduleRefreshFromResponse(response);
      }
      return { authenticated, refreshAttempted };
    } catch {
      return { authenticated: false, refreshAttempted };
    }
  }

  /**
   * Get current user data.
   * @param options.skipRefresh Do not try a token refresh on 401 (used while
   *   probing whether cookies work, where a refresh is pointless).
   */
  async getUser(options: { skipRefresh?: boolean } = {}): Promise<TUser> {
    const response = await this.request<{ user: TUser }>(
      this.endpoints.userMe,
      { method: 'GET' },
      true,
      !options.skipRefresh
    );
    return response.user;
  }

  /**
   * Update user data (profile fields, or password via { password } key)
   */
  async updateUser(data: UpdateUserData): Promise<TUser> {
    const response = await this.request<{ user: TUser; message?: string }>(
      this.endpoints.updateUser,
      {
        method: 'POST',
        body: JSON.stringify(data),
      },
      true
    );
    return response.user;
  }

  /**
   * Update password via the update_user endpoint.
   * Backend accepts { password: "newPass" } on POST /update_user.
   * currentPassword is included for backends that require verification.
   */
  async updatePassword(currentPassword: string, newPassword: string): Promise<void> {
    await this.request(
      this.endpoints.updatePassword,
      {
        method: 'POST',
        body: JSON.stringify({ password: newPassword, current_password: currentPassword }),
      },
      true
    );
  }

  /**
   * Request a password reset email
   */
  async requestPasswordReset(email: string): Promise<{ message: string }> {
    return this.request<{ message: string }>(
      this.endpoints.requestPasswordReset,
      {
        method: 'POST',
        body: JSON.stringify({ email }),
      }
    );
  }

  /**
   * Complete password reset with token and new password
   */
  async resetPassword(token: string, newPassword: string): Promise<{ message: string }> {
    return this.request<{ message: string }>(
      `${this.endpoints.resetPassword}/${token}`,
      {
        method: 'POST',
        body: JSON.stringify({ password: newPassword }),
      }
    );
  }

  /**
   * Change the authenticated user's email address.
   * Backend re-issues tokens bound to the new email (body + cookies) and
   * marks the account unverified pending re-verification.
   */
  async changeEmail(newEmail: string, password: string): Promise<AuthResponse> {
    return this.request<AuthResponse>(
      this.endpoints.changeEmail,
      {
        method: 'POST',
        body: JSON.stringify({ new_email: newEmail, password }),
      },
      true
    );
  }

  /**
   * Permanently delete the authenticated user's account.
   * Backend blacklists the current token and clears auth cookies.
   */
  async deleteAccount(password?: string): Promise<{ message: string }> {
    const result = await this.request<{ message: string }>(
      this.endpoints.deleteAccount,
      {
        method: 'POST',
        body: JSON.stringify(password ? { password } : {}),
      },
      true
    );
    await this.storage.clearTokens();
    return result;
  }

  /**
   * Resend email verification
   */
  async resendVerificationEmail(): Promise<{ message: string }> {
    return this.request<{ message: string }>(
      this.endpoints.resendVerification,
      { method: 'POST' },
      true
    );
  }

  /**
   * Upload profile picture (multipart/form-data)
   */
  async uploadProfilePicture(file: File | Blob): Promise<{ message: string; url?: string }> {
    const formData = new FormData();
    formData.append('profile_picture', file);

    const url = this.getUrl(this.endpoints.uploadProfilePicture);
    const headers: Record<string, string> = { ...this.config.customHeaders };
    const usingLocalStorage = await this.storage.shouldUseLocalStorage();
    if (usingLocalStorage) {
      const accessToken = await this.storage.getAccessToken();
      if (accessToken) {
        headers['Authorization'] = `Bearer ${accessToken}`;
      }
    }
    // Do NOT set Content-Type; the browser sets multipart boundary automatically
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: formData,
      credentials: 'include',
    });
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw AuthError.fromResponse(response.status, errorData);
    }
    return response.json();
  }

  /**
   * Answer an MFA challenge. The code is sent as `token`, with the
   * challenge's `mfa_ticket` (flask-headless-auth >= 0.3.0) and/or `email`
   * (0.2.x). The response is a normal token response (tokens in the body
   * and/or httpOnly cookies, plus expiry fields).
   *
   * verifyMfa({ token, mfaTicket }) is the 0.3.0 form; the 1.2.x
   * verifyMfa(email, code) form still works.
   */
  async verifyMfa(input: VerifyMfaInput): Promise<AuthResponse>;
  async verifyMfa(email: string, mfaToken: string): Promise<AuthResponse>;
  async verifyMfa(inputOrEmail: VerifyMfaInput | string, mfaToken?: string): Promise<AuthResponse> {
    const input: VerifyMfaInput =
      typeof inputOrEmail === 'string' ? { email: inputOrEmail, token: mfaToken ?? '' } : inputOrEmail;
    const body: Record<string, string> = { token: input.token };
    if (input.mfaTicket) body.mfa_ticket = input.mfaTicket;
    if (input.email) body.email = input.email;
    return this.request<AuthResponse>(this.endpoints.verifyMfa, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  }

  /**
   * Get access token for making authenticated API calls
   * Returns token string for localStorage mode, or null for cookie mode
   * 
   * In cookie mode, users should use credentials: 'include' in their fetch calls
   * In localStorage mode, users should add Authorization: Bearer <token> header
   * 
   * @param options.forceRefresh - Force refresh token before returning (default: false)
   * @returns Token string or null (null means cookie mode)
   */
  async getAccessToken(options: { forceRefresh?: boolean } = {}): Promise<string | null> {
    const usingLocalStorage = await this.storage.shouldUseLocalStorage();
    
    // Cookie mode - no token to return, cookies are sent automatically
    if (!usingLocalStorage) {
      // If force refresh requested, do it but still return null (cookie mode)
      if (options.forceRefresh) {
        await this.refreshToken();
      }
      return null;
    }
    
    // localStorage mode - return token string
    let token = await this.storage.getAccessToken();
    
    // If force refresh or no token, try to refresh
    if (options.forceRefresh || !token) {
      this.log.debug('[AuthClient] Refreshing token...');
      const refreshed = await this.refreshToken();
      if (refreshed) {
        token = await this.storage.getAccessToken();
      }
    }
    
    return token;
  }

  /**
   * Refresh access token with race condition protection
   */
  async refreshToken(): Promise<boolean> {
    // Prevent multiple simultaneous refresh attempts within this tab
    if (this.refreshPromise) {
      this.log.debug('[AuthClient] Refresh already in progress, waiting...');
      return this.refreshPromise;
    }

    if (!this.acquireRefreshLock()) {
      this.log.debug('[AuthClient] Another tab is refreshing, waiting for it instead of racing...');
      // Shared like a real refresh, so concurrent callers in this tab wait
      // on one listener instead of each attaching their own.
      const waiting = this.refreshAfterOtherTab();
      this.refreshPromise = waiting;
      try {
        return await waiting;
      } finally {
        if (this.refreshPromise === waiting) this.refreshPromise = null;
      }
    }

    const performing = this.performLockedRefresh();
    this.refreshPromise = performing;
    try {
      return await performing;
    } finally {
      if (this.refreshPromise === performing) this.refreshPromise = null;
    }
  }

  /** Run the refresh while holding the cross-tab lock, then publish the outcome and release it. */
  private async performLockedRefresh(): Promise<boolean> {
    let ok = false;
    try {
      ok = await this._performRefresh();
      return ok;
    } finally {
      this.releaseRefreshLock({ ok, reason: ok ? null : this.lastRefreshFailure });
    }
  }

  /**
   * Another tab held the lock. Wait for it, then verify what happened
   * rather than assuming success: the published outcome if the other tab
   * wrote one, else (localStorage mode) whether the stored access token
   * actually changed. If neither tells us (the other tab crashed, or runs
   * an older version of this library in cookie mode), refresh ourselves.
   */
  private async refreshAfterOtherTab(): Promise<boolean> {
    const since = Date.now();
    let usingLocalStorage = false;
    let tokenBefore: string | null = null;
    try {
      usingLocalStorage = await this.storage.shouldUseLocalStorage();
      if (usingLocalStorage) tokenBefore = await this.storage.getAccessToken();
    } catch {
      // Treat as unknown.
    }

    await this.waitForOtherTabRefresh();

    const published = this.readPublishedRefreshResult(since);
    let verified: boolean | null = published ? published.ok : null;
    if (verified === null && usingLocalStorage) {
      const tokenAfter = await this.storage.getAccessToken().catch(() => null);
      if (tokenAfter && tokenAfter !== tokenBefore) verified = true;
    }

    if (verified === true) {
      this.lastRefreshFailure = null;
      // The other tab refreshed the shared tokens; this tab's proactive
      // timer already fired (that may be what brought us here), so
      // without rescheduling from the new token this tab would stop
      // refreshing proactively for good.
      await this.rescheduleFromStoredToken();
      return true;
    }
    if (verified === false && published) {
      this.lastRefreshFailure = published.reason ?? 'rejected';
      return false;
    }

    // Unknown outcome: do it ourselves, once.
    if (!this.acquireRefreshLock()) {
      this.lastRefreshFailure = 'server';
      return false;
    }
    return this.performLockedRefresh();
  }

  /**
   * Why the last refresh failed, or null if it succeeded. Lets callers
   * tell "session is gone" (`'rejected'`) apart from transient failures
   * where stored tokens are still good.
   */
  getLastRefreshFailure(): RefreshFailureReason | null {
    return this.lastRefreshFailure;
  }

  private async rescheduleFromStoredToken(): Promise<void> {
    if (!this.config.enableProactiveRefresh || !this.active) return;
    try {
      if (await this.storage.shouldUseLocalStorage()) {
        const token = await this.storage.getAccessToken();
        if (token) this.scheduleTokenRefresh(token);
        return;
      }
      // Cookie mode: the token is unreadable; keep the chain alive on the
      // fallback interval (the next refresh response reschedules precisely).
      this.scheduleTokenRefresh('', null);
    } catch {
      // Best effort; the reactive 401 path still recovers.
    }
  }

  /**
   * Internal refresh implementation
   */
  private async _performRefresh(): Promise<boolean> {
    const generation = this.sessionGeneration;
    const superseded = () => {
      if (generation === this.sessionGeneration) return false;
      this.log.debug('[AuthClient] Session ended while refresh was in flight; discarding result');
      this.lastRefreshFailure = 'superseded';
      return true;
    };
    try {
      const usingLocalStorage = await this.storage.shouldUseLocalStorage();
      const headers: Record<string, string> = {
        ...this.config.customHeaders,
        'Content-Type': 'application/json',
      };

      if (usingLocalStorage) {
        const refreshToken = await this.storage.getRefreshToken();
        if (refreshToken) {
          headers['Authorization'] = `Bearer ${refreshToken}`;
        } else {
          this.log.debug('[AuthClient] No refresh token found in localStorage');
          this.lastRefreshFailure = 'no_refresh_token';
          return false;
        }
      }

      const url = this.getUrl(this.endpoints.tokenRefresh);
      const response = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers,
      });

      if (superseded()) return false;

      if (!response.ok) {
        this.log.debug(`[AuthClient] Refresh failed with status ${response.status}`);
        this.clearRefreshSchedule();
        // Only a definitive rejection of the refresh token ends the
        // session. A 5xx (backend restarting, DB blip) is transient:
        // wiping stored tokens on it logged users out for good over a
        // momentary outage.
        if ([400, 401, 403, 422].includes(response.status)) {
          this.lastRefreshFailure = 'rejected';
          await this.storage.clearTokens();
        } else {
          this.lastRefreshFailure = 'server';
        }
        return false;
      }

      const data: AuthResponse = await response.json().catch(() => ({}));
      if (superseded()) return false;

      // Update tokens if in localStorage mode
      if (data.access_token && data.refresh_token && usingLocalStorage) {
        await this.storage.setTokens(data.access_token, data.refresh_token);
      }
      // Schedule the next refresh from this response: the token if one is
      // readable, else expires_in / access_token_expires_at (cookie mode on
      // flask-headless-auth >= 0.3.0), else tokenRefreshInterval. Before
      // 1.3.0 a cookie-mode response without a body token scheduled
      // nothing, so the proactive chain died after one refresh.
      // armRefreshTimer() is a no-op once this client is disposed, so a
      // refresh that lands after unmount does not re-arm a timer.
      this.scheduleRefreshFromResponse(data);

      this.log.debug('[AuthClient] Token refresh successful');
      this.lastRefreshFailure = null;
      return true;
    } catch (error) {
      this.log.debug('[AuthClient] Token refresh failed:', error);
      // A thrown fetch is a network failure (offline, DNS, CORS), not a
      // verdict on the refresh token. Keep stored tokens so the session
      // survives the blip; only the schedule is stopped.
      this.lastRefreshFailure = superseded() ? 'superseded' : 'network';
      this.clearRefreshSchedule();
      return false;
    }
  }

  /**
   * Exchange a single-use `oauth_code` (backend AUTHSVC_OAUTH_TOKEN_TRANSPORT
   * = 'code') for a session. Returns the same shape as login(): tokens in
   * the body when the backend's delivery mode puts them there, otherwise
   * httpOnly cookies are set and only `user` comes back. An MFA account
   * gets `{ mfa_required, mfa_ticket }` instead.
   *
   * The code is single-use, so duplicate calls with the same code (React
   * StrictMode double effects, two AuthProvider instances, the popup and
   * redirect paths racing) share one request instead of the second one
   * failing with invalid_or_expired_code and clobbering the first's result.
   */
  exchangeOAuthCode(code: string): Promise<AuthResponse> {
    const exchanges = getOAuthGlobalState().exchanges;
    const key = `${this.getUrl(this.endpoints.oauthExchange)}|${code}`;
    const existing = exchanges.get(key);
    if (existing) return existing;

    const pending = this.request<AuthResponse>(this.endpoints.oauthExchange, {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
    exchanges.set(key, pending);
    // Keep a settled entry around briefly so a late duplicate call gets the
    // same answer, then drop it so the map does not grow without bound.
    const forget = () => {
      const timer: any = setTimeout(() => {
        if (exchanges.get(key) === pending) exchanges.delete(key);
      }, 60_000);
      timer?.unref?.();
    };
    pending.then(forget, forget);
    return pending;
  }

  /**
   * Which OAuth providers the backend has configured
   * (GET {apiPrefix}/oauth/providers, flask-headless-auth >= 0.3.0).
   */
  async getOAuthProviders(): Promise<OAuthProvidersResponse> {
    return this.request<OAuthProvidersResponse>(this.endpoints.oauthProviders, { method: 'GET' });
  }

  /** Backend path that starts an OAuth login for `provider`. */
  getOAuthLoginPath(provider: OAuthProvider): string {
    if (provider === 'google') return this.endpoints.googleLogin;
    if (provider === 'microsoft') return this.endpoints.microsoftLogin;
    const template = this.endpoints.oauthLogin || DEFAULT_ENDPOINTS.oauthLogin;
    const id = encodeURIComponent(provider);
    return template.includes('{provider}') ? template.replace('{provider}', id) : `${template.replace(/\/$/, '')}/${id}`;
  }

  /**
   * Get OAuth login URL
   * @param provider - OAuth provider id ('google', 'microsoft', or any provider the backend serves)
   * @param redirectUri - Frontend redirect URI after OAuth
   * @param customParams - Optional key-value pairs passed as query params to the backend.
   *   The backend stores them in the OAuth state and exposes them via
   *   `g.oauth_custom_data` for after_request hooks (e.g. promo codes).
   *   A `redirect_uri` key is ignored.
   */
  getOAuthUrl(provider: OAuthProvider, redirectUri?: string, customParams?: Record<string, string>): string {
    const url = this.getUrl(this.getOAuthLoginPath(provider));
    
    const finalRedirectUri = redirectUri || (typeof window !== 'undefined' ? window.location.origin : '');
    
    const params = new URLSearchParams({ redirect_uri: finalRedirectUri });
    if (customParams) {
      for (const [key, value] of Object.entries(customParams)) {
        if (key === 'redirect_uri') continue;
        if (value) params.set(key, value);
      }
    }
    
    return `${url}?${params.toString()}`;
  }

  /**
   * Initialize JWT-aware refresh after login/signup
   * Should be called after successful authentication
   */
  initializeRefreshSchedule(accessToken: string): void {
    this.scheduleTokenRefresh(accessToken);
  }

  /**
   * Get configuration
   */
  getConfig(): Required<AuthConfig> {
    return { ...this.config };
  }

  /**
   * Cleanup on logout
   */
  async cleanup(): Promise<void> {
    this.sessionGeneration++;
    this.clearRefreshSchedule();
    this.refreshPromise = null;
    this.releaseRefreshLock();
  }

  /**
   * Stop all proactive scheduling for good: clears the timer, and a
   * refresh still in flight will not re-arm one when it lands. Stored
   * tokens are left alone. AuthProvider calls this on unmount and when it
   * replaces this client for a new config. activate() undoes it (React
   * StrictMode runs effect cleanups once on mount).
   */
  dispose(): void {
    this.active = false;
    this.clearRefreshSchedule();
  }

  /** Re-enable scheduling after dispose(). Does not arm a timer by itself. */
  activate(): void {
    this.active = true;
  }

  /** False after dispose(). */
  isActive(): boolean {
    return this.active;
  }
}

export default AuthClient;
