/**
 * Shared plumbing for delivering an OAuth popup result back to the window
 * that opened it.
 *
 * `window.opener` is not a reliable channel on its own: Google and
 * Microsoft serve their sign-in pages with Cross-Origin-Opener-Policy
 * headers, and once the popup has navigated through them the browser may
 * sever the opener relationship for good (`window.opener === null` in the
 * popup, and `popup.closed` can read `true` in the opener even while the
 * popup is still open). The user is then signed in server-side but the app
 * never hears about it. So the callback page delivers its result over
 * three channels at once (postMessage to the opener, a same-origin
 * BroadcastChannel, and a nonce-namespaced localStorage key) and the opener
 * listens on all three, accepting only payloads carrying the nonce it
 * generated for this attempt.
 *
 * Everything here is SSR and React Native safe: every browser API is
 * feature-detected at call time and every access that can throw (Safari
 * private mode, sandboxed iframes, storage disabled by policy) is wrapped.
 */

/** Message `type` used on every channel. Kept as 'oauth-tokens' because
 * existing hand-written callback pages already post exactly this value. */
export const OAUTH_MESSAGE_TYPE = 'oauth-tokens';

/** BroadcastChannel name shared by the opener and the callback page. */
export const OAUTH_BROADCAST_CHANNEL = 'headlesskits-oauth';

/** localStorage key prefix; the nonce is appended. */
export const OAUTH_STORAGE_PREFIX = 'headlesskits_oauth_result:';

/** Query parameter the opener appends to its callback URL. */
export const OAUTH_NONCE_PARAM = 'oauth_nonce';

/** How long a result written to localStorage stays valid. */
export const OAUTH_RESULT_TTL_MS = 60_000;

/**
 * Payload delivered from the callback page to the opener. Exactly one of
 * the tokens pair, `oauth_code`, `error`, or `session: 'cookie'` is set.
 * `session: 'cookie'` means the backend set httpOnly cookies and put
 * nothing in the URL (AUTHSVC_TOKEN_DELIVERY='cookies_only'), so the opener
 * should verify the session with a cookie-authenticated request.
 */
export interface OAuthPopupMessage {
  type: string;
  nonce?: string;
  access_token?: string;
  refresh_token?: string;
  oauth_code?: string;
  error?: string;
  session?: 'cookie';
  /** Only present on the localStorage copy. Epoch ms. */
  expiresAt?: number;
}

/**
 * Cryptographically random nonce, used to correlate one popup attempt with
 * its result. Not a secret against same-origin code (which can read
 * localStorage anyway); it stops stale results from an earlier attempt, or
 * another tab's attempt, from being accepted.
 */
export function generateOAuthNonce(): string {
  const c: Crypto | undefined = (globalThis as any).crypto;
  try {
    if (c && typeof c.randomUUID === 'function') {
      return c.randomUUID().replace(/-/g, '');
    }
  } catch {
    // randomUUID throws in insecure (http) contexts in some browsers.
  }
  try {
    if (c && typeof c.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      c.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    // Fall through to the non-crypto fallback below.
  }
  // Last resort (very old engines). Still unique enough to correlate an
  // attempt with its result; see the note above on what the nonce is for.
  let out = '';
  for (let i = 0; i < 4; i++) out += Math.random().toString(16).slice(2, 10).padEnd(8, '0');
  return out + Date.now().toString(16);
}

/** localStorage if usable, otherwise null. Never throws. */
export function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    const ls = (window as any).localStorage as Storage | undefined;
    if (!ls || typeof ls.getItem !== 'function') return null;
    return ls;
  } catch {
    return null;
  }
}

/** sessionStorage if usable, otherwise null. Never throws. */
export function getSafeSessionStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    const ss = (window as any).sessionStorage as Storage | undefined;
    if (!ss || typeof ss.getItem !== 'function') return null;
    return ss;
  } catch {
    return null;
  }
}

/** A BroadcastChannel on `name`, or null where unsupported. Never throws. */
export function openBroadcastChannel(name: string = OAUTH_BROADCAST_CHANNEL): BroadcastChannel | null {
  try {
    const BC = (globalThis as any).BroadcastChannel as typeof BroadcastChannel | undefined;
    if (typeof BC !== 'function') return null;
    return new BC(name);
  } catch {
    return null;
  }
}

export function oauthStorageKey(nonce: string, prefix: string = OAUTH_STORAGE_PREFIX): string {
  return `${prefix}${nonce}`;
}

/** Parse a stored result; null if missing, malformed or expired. */
export function parseStoredOAuthResult(raw: string | null | undefined, now: number = Date.now()): OAuthPopupMessage | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as OAuthPopupMessage;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.expiresAt === 'number' && parsed.expiresAt < now) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Read (without removing) the stored result for `nonce`. Never throws. */
export function readStoredOAuthResult(nonce: string, prefix: string = OAUTH_STORAGE_PREFIX): OAuthPopupMessage | null {
  const ls = getSafeLocalStorage();
  if (!ls) return null;
  try {
    return parseStoredOAuthResult(ls.getItem(oauthStorageKey(nonce, prefix)));
  } catch {
    return null;
  }
}

/** Write the result for `nonce` with a short expiry. Returns success. */
export function writeStoredOAuthResult(
  nonce: string,
  message: OAuthPopupMessage,
  prefix: string = OAUTH_STORAGE_PREFIX,
  ttlMs: number = OAUTH_RESULT_TTL_MS
): boolean {
  const ls = getSafeLocalStorage();
  if (!ls) return false;
  try {
    ls.setItem(oauthStorageKey(nonce, prefix), JSON.stringify({ ...message, expiresAt: Date.now() + ttlMs }));
    return true;
  } catch {
    return false;
  }
}

export function removeStoredOAuthResult(nonce: string, prefix: string = OAUTH_STORAGE_PREFIX): void {
  const ls = getSafeLocalStorage();
  if (!ls) return;
  try {
    ls.removeItem(oauthStorageKey(nonce, prefix));
  } catch {
    // Best effort; expired entries are garbage collected later.
  }
}

/** Remove every expired or unparsable result entry. Never throws. */
export function gcStoredOAuthResults(prefix: string = OAUTH_STORAGE_PREFIX, now: number = Date.now()): void {
  const ls = getSafeLocalStorage();
  if (!ls) return;
  try {
    const stale: string[] = [];
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i);
      if (!key || !key.startsWith(prefix)) continue;
      if (!parseStoredOAuthResult(ls.getItem(key), now)) stale.push(key);
    }
    stale.forEach((key) => ls.removeItem(key));
  } catch {
    // Best effort.
  }
}

/**
 * Per-page-load state shared across bundle entries. The package ships
 * `index` and `core` as separate bundles (no code splitting), so a plain
 * module-level variable would exist twice if a consumer imports from both;
 * hanging it off globalThis keeps one copy per JS realm.
 */
interface OAuthGlobalState {
  /** In-flight or settled code exchanges, keyed by the single-use code. */
  exchanges: Map<string, Promise<any>>;
  /** Result parsed (and scrubbed from the URL) on this page load. */
  pendingRedirect: { result: import('./oauthUrl').OAuthUrlResult; at: number } | null;
  /** Last completeOAuthPopup() outcome, so repeat calls are idempotent. */
  lastCallback: any | null;
}

const GLOBAL_KEY = '__headlesskits_oauth_state__';

export function getOAuthGlobalState(): OAuthGlobalState {
  const g = globalThis as any;
  if (!g[GLOBAL_KEY]) {
    g[GLOBAL_KEY] = { exchanges: new Map(), pendingRedirect: null, lastCallback: null } as OAuthGlobalState;
  }
  return g[GLOBAL_KEY] as OAuthGlobalState;
}

/** Test helper: forget all per-page-load OAuth state. */
export function __resetOAuthGlobalStateForTests(): void {
  delete (globalThis as any)[GLOBAL_KEY];
}
