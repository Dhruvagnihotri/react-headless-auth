/**
 * completeOAuthPopup: run this on the page the backend redirects to after
 * OAuth (the popup's callback page, e.g. /auth/oauth-callback). It replaces
 * the hand-written "read tokens, postMessage, close" pages consumers used
 * to maintain.
 *
 * Order of operations matters and is deliberate:
 * 1. Parse the URL (fragment, query, oauth_code, error, oauth_nonce).
 * 2. Scrub every one of those from window.location via
 *    history.replaceState, synchronously, before anything else can run.
 * 3. Deliver the result over every available channel: window.opener
 *    (postMessage to our own origin), a BroadcastChannel, and a
 *    nonce-namespaced localStorage entry with a short expiry. Any one of
 *    them reaching the opener is enough; the opener accepts the first.
 * 4. Try to close the popup.
 *
 * With no nonce and no opener this is a full-page redirect flow, not a
 * popup: nothing is delivered, and the parsed result is returned (and
 * handed to AuthProvider on this page) so the caller completes in place.
 */

import {
  OAUTH_BROADCAST_CHANNEL,
  OAUTH_MESSAGE_TYPE,
  OAUTH_STORAGE_PREFIX,
  OAUTH_RESULT_TTL_MS,
  type OAuthPopupMessage,
  gcStoredOAuthResults,
  getOAuthGlobalState,
  openBroadcastChannel,
  writeStoredOAuthResult,
} from './oauthChannel';
import {
  type OAuthUrlResult,
  getCurrentHref,
  parseOAuthCallbackUrl,
  scrubOAuthParamsFromLocation,
} from './oauthUrl';

export interface CompleteOAuthPopupOptions {
  /** Message `type`. Default 'oauth-tokens'. */
  messageType?: string;
  /** BroadcastChannel name. Default 'headlesskits-oauth'. */
  channelName?: string;
  /** localStorage key prefix. Default 'headlesskits_oauth_result:'. */
  storageKeyPrefix?: string;
  /** Lifetime of the localStorage copy. Default 60000 ms. */
  storageTtlMs?: number;
  /** Close the popup after delivering. Default true. */
  autoClose?: boolean;
  /** Delay before window.close(), giving channels time to flush. Default 100 ms. */
  closeDelayMs?: number;
}

export type OAuthCallbackMode =
  /** Popup callback: result delivered to the opener. */
  | 'popup'
  /** Full-page redirect: no opener and no nonce. Complete in place. */
  | 'redirect'
  /** No OAuth parameters on this URL. */
  | 'none';

export interface CompleteOAuthPopupResult {
  mode: OAuthCallbackMode;
  nonce: string | null;
  /**
   * What the URL carried. `{ kind: 'none' }` with mode 'popup' means the
   * backend used cookie-only delivery; the opener verifies via cookies.
   */
  result: OAuthUrlResult;
  delivered: { opener: boolean; broadcast: boolean; storage: boolean };
  /** True if window.close() was scheduled. */
  closing: boolean;
}

function buildMessage(type: string, nonce: string | null, result: OAuthUrlResult): OAuthPopupMessage {
  const base: OAuthPopupMessage = { type };
  if (nonce) base.nonce = nonce;
  switch (result.kind) {
    case 'tokens':
      return { ...base, access_token: result.access_token, refresh_token: result.refresh_token };
    case 'code':
      return { ...base, oauth_code: result.code };
    case 'error':
      return { ...base, error: result.error };
    default:
      return { ...base, session: 'cookie' };
  }
}

function getOpener(): Window | null {
  try {
    if (typeof window === 'undefined') return null;
    const opener = window.opener as Window | null;
    if (!opener || opener === window) return null;
    return opener;
  } catch {
    return null;
  }
}

function getOrigin(): string | null {
  try {
    return typeof window !== 'undefined' && window.location ? window.location.origin : null;
  } catch {
    return null;
  }
}

/**
 * See the file comment. Safe to call during SSR or in React Native (returns
 * mode 'none'). Idempotent within a page load: a second call (React
 * StrictMode, remount) returns the first call's outcome without delivering
 * again, since the URL has already been scrubbed.
 */
export function completeOAuthPopup(options: CompleteOAuthPopupOptions = {}): CompleteOAuthPopupResult {
  const {
    messageType = OAUTH_MESSAGE_TYPE,
    channelName = OAUTH_BROADCAST_CHANNEL,
    storageKeyPrefix = OAUTH_STORAGE_PREFIX,
    storageTtlMs = OAUTH_RESULT_TTL_MS,
    autoClose = true,
    closeDelayMs = 100,
  } = options;

  const none: CompleteOAuthPopupResult = {
    mode: 'none',
    nonce: null,
    result: { kind: 'none' },
    delivered: { opener: false, broadcast: false, storage: false },
    closing: false,
  };

  const href = getCurrentHref();
  if (!href) return none;

  // 1 + 2: parse, then scrub before doing anything else.
  const parsed = parseOAuthCallbackUrl(href);
  if (parsed.hasOAuthParams) {
    scrubOAuthParamsFromLocation({ includeError: true });
  }

  const state = getOAuthGlobalState();
  if (!parsed.hasOAuthParams) {
    // Already handled on this page load (StrictMode double effect, or a
    // remount): return the first outcome rather than "nothing here".
    return state.lastCallback ?? none;
  }

  const { nonce, result } = parsed;
  const opener = getOpener();

  if (!nonce && !opener) {
    // Full-page redirect flow. Hand the result to AuthProvider (if it is
    // mounted on this page it picks this up in its init effect) and let the
    // caller complete in place.
    if (result.kind !== 'none') {
      state.pendingRedirect = { result, at: Date.now() };
    }
    const outcome: CompleteOAuthPopupResult = { ...none, mode: result.kind === 'none' ? 'none' : 'redirect', result };
    state.lastCallback = outcome;
    return outcome;
  }

  // 3: deliver on every channel.
  const message = buildMessage(messageType, nonce, result);
  const delivered = { opener: false, broadcast: false, storage: false };
  const origin = getOrigin();

  if (opener && origin) {
    try {
      opener.postMessage(message, origin);
      delivered.opener = true;
    } catch {
      // Opener navigated away or is cross-origin now; other channels cover it.
    }
  }

  // The BroadcastChannel and localStorage channels require a nonce: without
  // one the opener cannot tell this result apart from any other attempt.
  if (nonce) {
    const channel = openBroadcastChannel(channelName);
    if (channel) {
      try {
        channel.postMessage(message);
        delivered.broadcast = true;
      } catch {
        // Ignore; localStorage still covers it.
      }
      try {
        channel.close();
      } catch {
        // Ignore.
      }
    }
    gcStoredOAuthResults(storageKeyPrefix);
    delivered.storage = writeStoredOAuthResult(nonce, message, storageKeyPrefix, storageTtlMs);
  }

  // 4: close.
  let closing = false;
  if (autoClose && typeof window !== 'undefined' && typeof window.close === 'function') {
    closing = true;
    setTimeout(() => {
      try {
        window.close();
      } catch {
        // Some browsers refuse; the UI can show "you can close this window".
      }
    }, closeDelayMs);
  }

  const outcome: CompleteOAuthPopupResult = { mode: 'popup', nonce, result, delivered, closing };
  state.lastCallback = outcome;
  return outcome;
}

export default completeOAuthPopup;
