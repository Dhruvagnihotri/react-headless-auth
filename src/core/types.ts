/**
 * Core type definitions for @headlesskit/react-auth
 * Framework-agnostic types that can be used anywhere
 */

import type { AuthLogger, LogLevel } from './logger';
export type { AuthLogger, LogLevel } from './logger';

export interface User {
  id: string | number;
  username?: string;
  email: string;
  first_name: string;
  last_name: string;
  full_name?: string;
  is_verified: boolean;
  is_active?: boolean;
  phone_number?: string;
  bio?: string;
  occupation?: string;
  date_of_birth?: string;
  address?: string;
  city?: string;
  state?: string;
  country?: string;
  zip_code?: string;
  profile_picture?: string;
  provider?: string;
  mfa_enabled?: boolean;
  created_at?: string;
  updated_at?: string;
  last_login_at?: string;
  
  // RBAC fields
  role_id?: number | null;
  role?: Role;
  role_name?: string | null;
  permissions?: string[];
  
  // Multi-tenancy / practice fields (app-specific, passed through)
  practice_id?: number | null;
  provider_type?: string | null;
  specialty?: string | null;
  license_number?: string | null;
  npi_number?: string | null;
  
  // Subscription fields (if using with payments package)
  plan?: string;
  plan_name?: string;
  status?: string;
  plan_status?: string;
  stripe_customer_id?: string;
  stripe_subscription_id?: string;
  current_period_start?: string;
  current_period_end?: string;
  cancel_at_period_end?: boolean;
  trial_start?: string;
  trial_end?: string;
  is_subscribed?: boolean;
  is_on_trial?: boolean;
  days_until_renewal?: number;

  // Allow additional fields from custom user models
  [key: string]: any;
}

// ---------------------------------------------------------------------------
// RBAC Types
// ---------------------------------------------------------------------------

export interface Role {
  id: number;
  name: string;
  display_name?: string;
  description?: string;
  is_system?: boolean;
  permissions?: Permission[];
  metadata?: Record<string, any>;
  created_at?: string;
  updated_at?: string;
}

export interface Permission {
  id: number;
  name: string;
  display_name?: string;
  description?: string;
  category?: string;
  resource?: string;
  action?: string;
  is_system?: boolean;
  metadata?: Record<string, any>;
}

export interface CreateRoleInput {
  name: string;
  display_name?: string;
  description?: string;
  permission_ids?: number[];
}

export interface UpdateRoleInput {
  display_name?: string;
  description?: string;
}

export interface CreatePermissionInput {
  name: string;
  display_name?: string;
  description?: string;
  category?: string;
}

export interface RBACConfig {
  /** URL prefix for RBAC API endpoints (default: '/api/rbac') */
  rbacPrefix?: string;
  /** Auto-fetch permissions on login (default: true) */
  autoFetchPermissions?: boolean;
  /** Cache TTL for permissions in milliseconds (default: 300000 = 5 min) */
  permissionCacheTTL?: number;
}

export interface AdminConfig {
  /** URL prefix for Admin API endpoints (default: '/api/admin') */
  adminPrefix?: string;
}

export interface AuthTokens {
  access_token: string;
  refresh_token: string;
}

export interface LoginCredentials {
  email: string;
  password: string;
}

export interface SignupCredentials {
  username?: string;
  email: string;
  password: string;
  first_name?: string;
  last_name?: string;
  [key: string]: any;
}

export interface AuthResponse {
  success?: boolean;
  user?: User;
  access_token?: string;
  refresh_token?: string;
  error?: string;
  /** snake_case machine code (flask-headless-auth >= 0.3.0). */
  code?: string;
  message?: string;
  msg?: string;
  /** Set (with `mfa_ticket` on 0.3.0+) when the login needs a second factor before a session is issued. */
  mfa_required?: boolean;
  /** Opaque, short-lived ticket to send back to /verify-mfa with the code (flask-headless-auth >= 0.3.0). */
  mfa_ticket?: string;
  /** Access token lifetime in seconds (flask-headless-auth >= 0.3.0, every delivery mode). */
  expires_in?: number;
  /** Access token expiry as unix seconds (flask-headless-auth >= 0.3.0, every delivery mode). */
  access_token_expires_at?: number;
  // Allow additional fields from backend
  [key: string]: any;
}

/** A pending second-factor challenge (see `useAuth().mfaPending`). */
export interface MfaChallenge {
  /** Ticket from the server. null on flask-headless-auth 0.2.x, which identifies the user by email instead. */
  ticket: string | null;
  /** Where the challenge came from. */
  source: 'login' | 'signup' | 'oauth';
  /** Email the login was attempted with (password login only). Sent to legacy servers that have no ticket. */
  email?: string;
  /** Server message, e.g. "MFA token sent to your registered contact". */
  message?: string;
  /** Same-origin path to navigate to once the challenge is completed (redirect-flow OAuth). */
  returnTo?: string | null;
}

/** Result of login(), signup(), verifyMfa(code) and the OAuth helpers. */
export interface AuthActionResult<TUser = User> {
  success: boolean;
  /** Human-readable error (the server's `message`, or a library error code for client-side failures). */
  error?: string;
  /** Machine code: the server's `code`, or a library code such as 'session_not_established'. */
  code?: string;
  /** HTTP status of the failing request, when there was one. */
  status?: number;
  /** True when the server wants a second factor. Call `verifyMfa(code)`; no session exists yet. */
  mfaRequired?: boolean;
  /** The ticket of the pending challenge (also in `mfaPending`). */
  mfaTicket?: string;
  /** Server message (e.g. signup's "Registration successful"). */
  message?: string;
  /** The signed-in user on success. */
  user?: TUser;
}

/** Result of signup(). `accountCreated` is true when the server accepted the registration even if no session resulted. */
export interface SignupResult<TUser = User> extends AuthActionResult<TUser> {
  accountCreated?: boolean;
}

/**
 * OAuth provider id. 'google' and 'microsoft' map to the `googleLogin` /
 * `microsoftLogin` endpoints; any other id uses `endpoints.oauthLogin`
 * (default '/login/{provider}').
 */
export type OAuthProvider = 'google' | 'microsoft' | (string & {});

/** Options for a full-page OAuth redirect login. */
export interface OAuthRedirectOptions {
  /**
   * Same-origin relative path (e.g. '/dashboard') to navigate to after the
   * login completes. Absolute or protocol-relative URLs are ignored.
   */
  returnTo?: string;
  /** Extra query params for the backend (stored in the OAuth state, e.g. promo codes). */
  params?: Record<string, string>;
}

/** Options for a popup OAuth login. */
export interface OAuthPopupOptions {
  /** Callback page path inside this app. Default '/auth/oauth-callback'. */
  callbackPath?: string;
  /** Extra query params for the backend (stored in the OAuth state, e.g. promo codes). */
  params?: Record<string, string>;
  /**
   * When the popup is blocked, fall back to a full-page redirect that
   * returns to the current page (default true). The params are preserved.
   */
  fallbackToRedirect?: boolean;
}

export interface UpdateUserData {
  first_name?: string;
  last_name?: string;
  email?: string;
  phone_number?: string;
  bio?: string;
  occupation?: string;
  date_of_birth?: string;
  address?: string;
  city?: string;
  state?: string;
  country?: string;
  zip_code?: string;
  /** Include to change password via update_user endpoint */
  password?: string;
  [key: string]: any;
}

export interface AuthEndpoints {
  login: string;
  logout: string;
  signup: string;
  checkAuth: string;
  userMe: string;
  tokenRefresh: string;
  updateUser: string;
  updatePassword: string;
  googleLogin: string;
  microsoftLogin: string;
  requestPasswordReset: string;
  resetPassword: string;
  resendVerification: string;
  uploadProfilePicture: string;
  verifyMfa: string;
  changeEmail: string;
  deleteAccount: string;
  /** POST, exchanges a single-use `oauth_code` for a session (flask-headless-auth >= 0.3.0). */
  oauthExchange: string;
  /** GET, lists which OAuth providers the backend has configured (flask-headless-auth >= 0.3.0). */
  oauthProviders: string;
  /**
   * Login URL template for providers other than google/microsoft, with
   * `{provider}` replaced by the provider id. Default '/login/{provider}'.
   */
  oauthLogin?: string;
}

/** Response of GET {apiPrefix}/oauth/providers. */
export interface OAuthProvidersResponse {
  providers: { google: boolean; microsoft: boolean; [provider: string]: boolean };
  enabled: string[];
}

export type StorageStrategy = 'cookie-first' | 'localStorage-only' | 'auto';

export interface AuditConfig {
  /** URL prefix for Audit API endpoints (default: derived from apiPrefix) */
  auditPrefix?: string;
}

export interface AuthConfig {
  // Required
  apiBaseUrl: string;
  
  // Optional with defaults
  apiPrefix?: string;
  storageStrategy?: StorageStrategy;
  /**
   * Proactive refresh delay (ms) used when the access token lifetime is
   * unknown: no readable JWT and no `expires_in` / `access_token_expires_at`
   * in the token response (servers older than flask-headless-auth 0.3.0 in
   * cookie mode). Default 55 minutes.
   */
  tokenRefreshInterval?: number;
  // Proactively re-schedules a token refresh ~5min before every access
  // token's expiry, forever, independent of any real request ever being
  // made - keeps a tab silently authenticated even if nobody does
  // anything in it. The actual interval tracks your token's own lifetime
  // (lifetime - 5min lead) - e.g. ~10min for a 15min access token, ~55min
  // for a 60min one, not a fixed number regardless of config.
  //
  // Defaults true for backward compatibility (an existing consumer may
  // rely on tokens always being fresh without wrapping every call site in
  // a retry helper). Set false ONLY after confirming every authenticated
  // call in your app goes through one of: createAuthFetch/useAuthFetch,
  // or this library's own built-in retry (request(), used internally by
  // login/signup/getUser/updateUser/checkAuth/etc.). A raw fetch/axios/SWR
  // fetcher, an EventSource/WebSocket, or a cookie-authed
  // <img>/<a download> that bypasses all of those has no retry path at
  // all and will simply fail once the access token expires - this flag
  // doesn't add retry anywhere, it only stops the proactive loop that was
  // previously masking the need for one.
  //
  // Why you'd want this off: with it on, EVERY refresh - proactive or
  // reactive - looks identical server-side, so a server-side inactivity
  // timeout (e.g. AUTHSVC_SESSION_INACTIVITY_TIMEOUT in
  // flask-headless-auth, measured from the last real refresh call) can
  // never see genuine inactivity - an open, untouched tab refreshes itself
  // forever. Confirmed in production: sessions stayed "active" 24+ hours
  // past their configured 8-hour cutoff purely from this loop.
  enableProactiveRefresh?: boolean;

  // OAuth. The backend owns provider configuration; none of these are read
  // by the library. Use getOAuthProviders() to find out what is enabled.
  /** @deprecated Unused by the library. */
  enableGoogle?: boolean;
  /** @deprecated Unused by the library. */
  enableMicrosoft?: boolean;
  /** @deprecated Unused by the library (the backend holds the client id). */
  googleClientId?: string;
  /** @deprecated Unused by the library (the backend holds the client id). */
  microsoftClientId?: string;

  // Analytics
  /** @deprecated Unused by the library. Wire analytics through `hooks` instead. */
  enablePostHog?: boolean;
  /** @deprecated Unused by the library. */
  posthogApiKey?: string;
  
  // RBAC
  rbac?: RBACConfig;
  
  // Admin user-management
  admin?: AdminConfig;

  // Audit & session management
  audit?: AuditConfig;
  
  // Customization
  customHeaders?: Record<string, string>;
  endpoints?: Partial<AuthEndpoints>;
  
  /**
   * Prefix for every storage key the library owns in the token adapter and
   * localStorage (tokens, the cross-tab refresh lock, the login/logout
   * broadcast keys). Use it to run two independent auth instances on one
   * origin. Default '' keeps the 1.2.x key names (`auth_access_token`,
   * `__auth_refresh_lock__`, `headlesskits_auth_logout`, ...). A non-empty
   * value 'x' produces keys like 'x:auth_access_token'.
   */
  storageNamespace?: string;

  // Debugging
  /** Shorthand for logLevel 'debug'. */
  debug?: boolean;
  /** Minimum level that is logged. Default 'warn'. */
  logLevel?: LogLevel;
  /** Where log lines go. Default console. */
  logger?: AuthLogger;
}

/**
 * Token persistence backend. LocalStorageAdapter (default, browser) and
 * AsyncStorageAdapter (React Native) ship with the library; any object with
 * these methods works. `clear()` must remove only the library's own keys.
 */
export interface StorageAdapter {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
  clear(): void | Promise<void>;
}
