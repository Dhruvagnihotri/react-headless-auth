/**
 * Parsing and scrubbing of OAuth results that flask-headless-auth puts in
 * the frontend redirect URL. Depending on AUTHSVC_OAUTH_TOKEN_TRANSPORT the
 * backend appends one of:
 *
 *   'query'    (legacy default)  ?access_token=...&refresh_token=...
 *   'fragment'                   #access_token=...&refresh_token=...
 *   'code'                       ?oauth_code=<single-use, 60s TTL>
 *
 * and errors always arrive as ?error=<code>. For an account with MFA the
 * backend (0.3.0+) sends ?mfa_required=1&mfa_ticket=<ticket> instead of
 * tokens. The library appends ?oauth_nonce=<nonce> to every redirect_uri
 * it builds (popup and full-page redirect), which the backend preserves
 * verbatim, and results are only accepted when that nonce matches.
 *
 * Scrubbing must happen synchronously, before any await, network call or
 * hook, so that analytics (PostHog $current_url, Sentry breadcrumbs) and
 * the browser history never retain a token.
 */

import { OAUTH_NONCE_PARAM } from './oauthChannel';

export type OAuthUrlResult =
  | { kind: 'tokens'; access_token: string; refresh_token: string }
  | { kind: 'code'; code: string }
  | { kind: 'error'; error: string }
  | { kind: 'mfa'; ticket: string }
  | { kind: 'none' };

export interface ParsedOAuthUrl {
  result: OAuthUrlResult;
  /** The popup nonce, if this URL is a popup callback. */
  nonce: string | null;
  /** True if any OAuth-related parameter was present (and should be scrubbed). */
  hasOAuthParams: boolean;
}

const TOKEN_KEYS = ['access_token', 'refresh_token'];
const CODE_KEY = 'oauth_code';
const MFA_KEYS = ['mfa_required', 'mfa_ticket'];
const ERROR_KEYS = ['error', 'error_description'];

/**
 * The backend's error path historically built `f"{redirect_uri}?error=..."`
 * even when redirect_uri already had a query string, producing
 * `/cb?oauth_nonce=abc?error=x`. Treat any `?` inside the query as `&` so
 * both the nonce and the error survive parsing. Our own values never
 * contain a raw `?` (they are URL-encoded or hex).
 */
function parseSearch(search: string): URLSearchParams {
  const body = search.startsWith('?') ? search.slice(1) : search;
  return new URLSearchParams(body.replace(/\?/g, '&'));
}

function parseHash(hash: string): URLSearchParams {
  const body = hash.startsWith('#') ? hash.slice(1) : hash;
  // Only treat the fragment as parameters if it looks like key=value pairs;
  // an app anchor like #pricing is left alone.
  if (!body.includes('=')) return new URLSearchParams();
  return new URLSearchParams(body.replace(/\?/g, '&'));
}

function toUrl(href: string): URL | null {
  try {
    return new URL(href);
  } catch {
    return null;
  }
}

/**
 * Parse an OAuth result out of `href`. Pure; does not touch window.
 * Precedence: error, then tokens (fragment before query), then code.
 */
export function parseOAuthCallbackUrl(href: string): ParsedOAuthUrl {
  const url = toUrl(href);
  if (!url) return { result: { kind: 'none' }, nonce: null, hasOAuthParams: false };

  const query = parseSearch(url.search);
  const hash = parseHash(url.hash);
  const get = (key: string) => hash.get(key) ?? query.get(key);

  const nonce = get(OAUTH_NONCE_PARAM);
  const accessToken = get('access_token');
  const refreshToken = get('refresh_token');
  const code = get(CODE_KEY);
  const error = get('error');
  const mfaTicket = get('mfa_ticket');
  const mfaRequired = get('mfa_required');

  const hasOAuthParams = Boolean(nonce || accessToken || refreshToken || code || error || mfaTicket || mfaRequired);

  let result: OAuthUrlResult = { kind: 'none' };
  if (error) {
    result = { kind: 'error', error };
  } else if (accessToken && refreshToken) {
    result = { kind: 'tokens', access_token: accessToken, refresh_token: refreshToken };
  } else if (code) {
    result = { kind: 'code', code };
  } else if (mfaTicket) {
    result = { kind: 'mfa', ticket: mfaTicket };
  } else if (mfaRequired) {
    // MFA demanded but no ticket to answer it with.
    result = { kind: 'error', error: 'mfa_ticket_missing' };
  } else if (accessToken || refreshToken) {
    result = { kind: 'error', error: 'missing_tokens' };
  }

  return { result, nonce: nonce || null, hasOAuthParams };
}

export interface ScrubOptions {
  /** Also remove `error` / `error_description`. Default true. */
  includeError?: boolean;
}

/**
 * Return `href` with every OAuth parameter removed from both the query and
 * the fragment. A fragment that held only OAuth parameters is dropped.
 */
export function stripOAuthParams(href: string, options: ScrubOptions = {}): string {
  const { includeError = true } = options;
  const url = toUrl(href);
  if (!url) return href;

  const keys = [...TOKEN_KEYS, CODE_KEY, ...MFA_KEYS, OAUTH_NONCE_PARAM, ...(includeError ? ERROR_KEYS : [])];

  const query = parseSearch(url.search);
  let queryChanged = /\?/.test(url.search.slice(1));
  for (const key of keys) {
    if (query.has(key)) {
      query.delete(key);
      queryChanged = true;
    }
  }

  let hashOut = url.hash;
  const hash = parseHash(url.hash);
  let hashChanged = false;
  for (const key of keys) {
    if (hash.has(key)) {
      hash.delete(key);
      hashChanged = true;
    }
  }
  if (hashChanged) {
    const rest = hash.toString();
    hashOut = rest ? `#${rest}` : '';
  }

  if (!queryChanged && !hashChanged) return href;
  const search = query.toString();
  return `${url.origin}${url.pathname}${search ? `?${search}` : ''}${hashOut}`;
}

/**
 * Remove OAuth parameters from the current location via
 * history.replaceState, synchronously. Preserves history.state (Next.js
 * App Router keeps its own state there). Returns true if the URL changed.
 * No-op outside a browser (SSR, React Native).
 */
export function scrubOAuthParamsFromLocation(options: ScrubOptions = {}): boolean {
  try {
    if (typeof window === 'undefined' || !window.location || typeof window.location.href !== 'string') return false;
    const before = window.location.href;
    const after = stripOAuthParams(before, options);
    if (after === before) return false;
    const history = window.history;
    if (!history || typeof history.replaceState !== 'function') return false;
    history.replaceState(history.state, '', after);
    return true;
  } catch {
    return false;
  }
}

/** window.location.href, or null outside a browser. Never throws. */
export function getCurrentHref(): string | null {
  try {
    if (typeof window === 'undefined' || !window.location) return null;
    return typeof window.location.href === 'string' ? window.location.href : null;
  } catch {
    return null;
  }
}
