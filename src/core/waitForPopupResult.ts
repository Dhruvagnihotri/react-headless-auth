/**
 * Framework-agnostic "wait for an OAuth popup to finish" mechanic, pulled
 * out of AuthProvider.tsx's oauthLoginPopup so it's testable without
 * rendering a React component.
 */

import {
  OAUTH_BROADCAST_CHANNEL,
  OAUTH_STORAGE_PREFIX,
  type OAuthPopupMessage,
  getSafeLocalStorage,
  oauthStorageKey,
  openBroadcastChannel,
  parseStoredOAuthResult,
  readStoredOAuthResult,
  removeStoredOAuthResult,
} from './oauthChannel';

export interface PopupResult {
  success: boolean;
  error?: string;
  /** The account needs a second factor; no session exists yet. */
  mfaRequired?: boolean;
  mfaTicket?: string;
}

/** Largest delay setTimeout honours (larger values fire after ~1 ms). */
const MAX_TIMEOUT_MS = 2_147_483_647;
const clamp = (ms: number) => (Number.isFinite(ms) ? Math.min(MAX_TIMEOUT_MS, Math.max(0, ms)) : MAX_TIMEOUT_MS);

/** Minimal shape actually used - accepts the real `Window` returned by
 * `window.open`, or a test double with just these two members. `message`
 * events are only accepted when `event.source` is this object. */
export interface PopupHandle {
  readonly closed: boolean;
  close: () => void;
}

export interface WaitForPopupOptions {
  popup: PopupHandle;
  expectedOrigin: string;
  messageType: string;
  /**
   * Handlers for each result kind. Resolve (or return a PopupResult to
   * override the default `{ success: true }`, e.g. for an MFA challenge
   * found in the exchange response); throw to report failure.
   */
  onTokens: (tokens: { access_token: string; refresh_token: string }) => Promise<void | PopupResult>;
  /** Called with a single-use `oauth_code` (backend transport 'code'). */
  onCode?: (code: string) => Promise<void | PopupResult>;
  /** Called when the backend delivered cookies only (no tokens in the URL). */
  onCookieSession?: () => Promise<void | PopupResult>;
  /** Called when the popup reports `mfa_required` with a ticket. The promise then resolves `{ success: false, mfaRequired: true, mfaTicket }`. */
  onMfa?: (ticket: string) => void | Promise<void>;
  /** Abort to stop waiting; resolves `{ success: false, error }` with `signal.reason` when it is a string, else 'popup_cancelled'. */
  signal?: AbortSignal;
  /**
   * The nonce appended to this attempt's callback URL. When set, results
   * on the BroadcastChannel and localStorage channels are accepted only if
   * they carry this nonce, and `message` events carrying a different nonce
   * are ignored. Without it only the `message` channel is used (the
   * pre-1.3 behaviour).
   */
  nonce?: string;
  /**
   * Accept nonce-less `message` events (from a hand-written callback page
   * that predates the nonce) when `nonce` is set. Default true, so
   * upgrading the library alone never breaks an existing callback page,
   * but only under strict checks: the event must come from `popup` itself
   * (`event.source === popup`) AND from `expectedOrigin`. The
   * BroadcastChannel and localStorage channels never accept nonce-less
   * results.
   */
  allowLegacyMessages?: boolean;
  channelName?: string;
  storageKeyPrefix?: string;
  pollIntervalMs?: number;
  /**
   * After the popup reports closed, keep listening this long before giving
   * up with `popup_closed`. The callback page posts and then closes itself,
   * and with a COOP-severed opener `popup.closed` can read true while the
   * result is still in flight on BroadcastChannel/localStorage. Default
   * 2000 ms. Only applies when `nonce` is set.
   */
  closedGraceMs?: number;
  /**
   * When COOP severs the popup, Chrome reports `popup.closed === true` as
   * soon as the popup reaches the provider's page, while the user is still
   * signing in there. A real close hands focus back to this window; a
   * severed-but-open popup keeps it. So while this document does not have
   * focus, a "closed" popup is treated as possibly still open and the grace
   * countdown only starts once focus returns (the hard timeout still
   * applies). Default true. Only applies when `nonce` is set.
   */
  deferCloseWhileUnfocused?: boolean;
  timeoutMs?: number;
}

function documentHasFocus(): boolean {
  try {
    if (typeof document === 'undefined' || typeof document.hasFocus !== 'function') return true;
    return document.hasFocus();
  } catch {
    return true;
  }
}

/**
 * Resolves once exactly one of these happens:
 * 1. A result for this attempt arrives on any channel: a same-origin
 *    `message` event, the BroadcastChannel, a `storage` event, or the
 *    localStorage entry found by a poll tick (storage events do not fire in
 *    the writing tab, are flaky in some browsers, and are missed entirely
 *    if the popup finished before we attached the listener).
 * 2. The popup is closed and nothing arrives within `closedGraceMs`
 *    (counted from when this window has focus again, see
 *    `deferCloseWhileUnfocused`).
 * 3. `timeoutMs` elapses. The popup is closed on our end so it doesn't
 *    linger after we've given up on it.
 *
 * All exit paths go through one `claim()` gate that marks the result
 * resolved AND tears down every listener, the channel, all timers and the
 * localStorage entry in the same synchronous step - deliberately BEFORE
 * `onTokens` is awaited on the success path, not after. `onTokens` is a
 * real network round-trip, and OAuth callback pages typically self-close
 * immediately after posting their message; if claiming were bundled with
 * the final `resolve(...)` instead of happening synchronously up front,
 * the closed-popup poll could fire during that await, see the
 * (already-closed-by-design) popup, and resolve this as a failure - even
 * though the tokens were valid and about to be stored successfully. This
 * exact ordering bug shipped once already in an earlier version of this
 * fix; the test file next to this one exists specifically to catch it if
 * it ever recurs.
 */
export function waitForPopupResult(options: WaitForPopupOptions): Promise<PopupResult> {
  const {
    popup,
    expectedOrigin,
    messageType,
    onTokens,
    onCode,
    onCookieSession,
    onMfa,
    signal,
    nonce,
    allowLegacyMessages = true,
    channelName = OAUTH_BROADCAST_CHANNEL,
    storageKeyPrefix = OAUTH_STORAGE_PREFIX,
    pollIntervalMs = 500,
    closedGraceMs = 2000,
    deferCloseWhileUnfocused = true,
    timeoutMs = 5 * 60 * 1000,
  } = options;

  return new Promise<PopupResult>((resolve) => {
    let resolved = false;
    let pollClosed: ReturnType<typeof setInterval> | undefined;
    let hardTimeout: ReturnType<typeof setTimeout> | undefined;
    let graceTimeout: ReturnType<typeof setTimeout> | undefined;
    let channel: BroadcastChannel | null = null;
    const effectiveTimeoutMs = clamp(timeoutMs);
    const effectiveGraceMs = clamp(closedGraceMs);
    const hasWindow = typeof window !== 'undefined' && typeof (window as any).addEventListener === 'function';

    const cleanup = () => {
      if (hasWindow) {
        window.removeEventListener('message', handleMessage);
        window.removeEventListener('storage', handleStorage);
      }
      if (channel) {
        try {
          channel.removeEventListener('message', handleBroadcast as EventListener);
          channel.close();
        } catch {
          // Ignore.
        }
        channel = null;
      }
      if (pollClosed !== undefined) clearInterval(pollClosed);
      if (hardTimeout !== undefined) clearTimeout(hardTimeout);
      if (graceTimeout !== undefined) clearTimeout(graceTimeout);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (nonce) {
        removeStoredOAuthResult(nonce, storageKeyPrefix);
        // The callback page writes localStorage before posting, but in
        // another process; if its write is still in flight when the first
        // channel lands here, the removal above runs first. Remove again
        // shortly after so no result (possibly tokens) lingers.
        const again: any = setTimeout(() => removeStoredOAuthResult(nonce, storageKeyPrefix), 1000);
        again?.unref?.();
      }
    };

    const claim = (): boolean => {
      if (resolved) return false;
      resolved = true;
      cleanup();
      return true;
    };

    const finish = (result: PopupResult) => {
      if (claim()) resolve(result);
    };

    const run = async (fn: () => Promise<void | PopupResult>) => {
      try {
        const outcome = await fn();
        resolve(outcome && typeof outcome === 'object' && typeof outcome.success === 'boolean' ? outcome : { success: true });
      } catch (err: any) {
        resolve({ success: false, error: err?.message || 'oauth_failed' });
      }
    };

    /** Validate and act on a payload from any channel. */
    const accept = (data: OAuthPopupMessage | null | undefined, legacyAllowed: boolean): void => {
      if (!data || typeof data !== 'object') return;
      if (data.type !== messageType) return;
      if (nonce) {
        if (data.nonce === undefined || data.nonce === null) {
          if (!legacyAllowed) return;
        } else if (data.nonce !== nonce) {
          return;
        }
      }
      if (typeof data.expiresAt === 'number' && data.expiresAt < Date.now()) return;
      if (!claim()) return;

      const { access_token, refresh_token, oauth_code, error: popupError, session, mfa_required, mfa_ticket } = data;
      if (popupError) {
        resolve({ success: false, error: popupError });
      } else if (mfa_required && mfa_ticket) {
        const done = () => resolve({ success: false, mfaRequired: true, mfaTicket: mfa_ticket });
        if (onMfa) {
          Promise.resolve()
            .then(() => onMfa(mfa_ticket))
            .then(done, done);
        } else {
          done();
        }
      } else if (access_token && refresh_token) {
        void run(() => onTokens({ access_token, refresh_token }));
      } else if (oauth_code) {
        if (onCode) void run(() => onCode(oauth_code));
        else resolve({ success: false, error: 'no_code_handler' });
      } else if (session === 'cookie' && onCookieSession) {
        void run(onCookieSession);
      } else {
        resolve({ success: false, error: 'no_tokens' });
      }
    };

    function handleMessage(event: MessageEvent) {
      if (event.origin !== expectedOrigin) return;
      // Only the popup we opened may answer on this channel. Without this
      // any same-origin frame or window (or a page that got script into
      // one) could post a result.
      if (event.source !== (popup as unknown)) return;
      accept(event.data, allowLegacyMessages);
    }

    function onAbort() {
      const reason = (signal as any)?.reason;
      finish({ success: false, error: typeof reason === 'string' && reason ? reason : 'popup_cancelled' });
    }

    function handleBroadcast(event: MessageEvent) {
      accept(event.data, false);
    }

    function handleStorage(event: StorageEvent) {
      if (!nonce || event.key !== oauthStorageKey(nonce, storageKeyPrefix)) return;
      accept(parseStoredOAuthResult(event.newValue), false);
    }

    const checkStorage = () => {
      if (!nonce) return;
      accept(readStoredOAuthResult(nonce, storageKeyPrefix), false);
    };

    if (hasWindow) {
      window.addEventListener('message', handleMessage);
      if (nonce && getSafeLocalStorage()) {
        window.addEventListener('storage', handleStorage);
      }
    }
    if (nonce) {
      channel = openBroadcastChannel(channelName);
      if (channel) channel.addEventListener('message', handleBroadcast as EventListener);
    }

    pollClosed = setInterval(() => {
      checkStorage();
      if (resolved || graceTimeout !== undefined) return;
      let closed = false;
      try {
        closed = popup.closed;
      } catch {
        closed = false;
      }
      if (!closed) return;
      if (!nonce || effectiveGraceMs <= 0) {
        finish({ success: false, error: 'popup_closed' });
        return;
      }
      if (deferCloseWhileUnfocused && !documentHasFocus()) {
        // Probably a COOP-severed popup still in front; check again next tick.
        return;
      }
      graceTimeout = setTimeout(() => {
        checkStorage();
        finish({ success: false, error: 'popup_closed' });
      }, effectiveGraceMs);
    }, pollIntervalMs);

    hardTimeout = setTimeout(() => {
      try {
        if (!popup.closed) popup.close();
      } catch {
        // Ignoring: already resolving with a timeout error regardless of
        // whether we could close the popup ourselves (cross-origin
        // restrictions, browser quirks).
      }
      finish({ success: false, error: 'popup_timeout' });
    }, effectiveTimeoutMs);

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort);
    }

    // The popup may already have finished (fast cached sign-in) before we
    // got here.
    checkStorage();
  });
}

export default waitForPopupResult;
