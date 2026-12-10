/**
 * <OAuthCallback /> and useOAuthCallback(): drop-in replacement for a
 * hand-written OAuth popup callback page.
 *
 * Put it on the route your popup callback URL points at (by default
 * `/auth/oauth-callback`, see googleLoginPopup / microsoftLoginPopup):
 *
 * ```tsx
 * // app/auth/oauth-callback/page.tsx
 * 'use client';
 * import { OAuthCallback } from '@headlesskits/react-headless-auth';
 * export default function Page() {
 *   return <OAuthCallback />;
 * }
 * ```
 *
 * In a popup it scrubs the URL, delivers the result to the opener over
 * postMessage, BroadcastChannel and localStorage, and closes itself. If the
 * page was reached by a full-page redirect instead (no popup nonce, no
 * opener), the result is handed to the surrounding <AuthProvider>, and once
 * it has finished signing in the user is sent to `redirectTo`.
 */

import React, { ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AuthContext } from '../AuthContext';
import {
  completeOAuthPopup,
  type CompleteOAuthPopupOptions,
  type CompleteOAuthPopupResult,
} from '../../core/completeOAuthPopup';

// useLayoutEffect so the URL is scrubbed before any parent's passive
// effects run (analytics providers typically initialise there); plain
// useEffect on the server to avoid React's SSR warning.
const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export interface UseOAuthCallbackOptions extends CompleteOAuthPopupOptions {
  /**
   * Where to go after an in-place (full-page redirect) completion, once
   * AuthProvider has finished. Default '/'. Pass null to stay on the page.
   * Only used when an AuthProvider is mounted above this component.
   */
  redirectTo?: string | null;
  /** Navigation function. Default: window.location.replace. Pass your router's replace for a soft navigation. */
  navigate?: (path: string) => void;
  /** Called once with the raw outcome of completeOAuthPopup(). */
  onComplete?: (outcome: CompleteOAuthPopupResult) => void;
}

export type OAuthCallbackStatus =
  /** Still parsing, or waiting for AuthProvider to finish signing in. */
  | 'processing'
  /** Popup: result delivered to the opener; the window is closing. */
  | 'delivered'
  /** Redirect flow: signed in, navigating to `redirectTo`. */
  | 'redirecting'
  /** The provider or the backend reported an error. */
  | 'error'
  /** Nothing to do (no OAuth parameters, and no AuthProvider to defer to). */
  | 'idle';

export interface UseOAuthCallbackReturn {
  status: OAuthCallbackStatus;
  error: string | null;
  outcome: CompleteOAuthPopupResult | null;
}

export function useOAuthCallback(options: UseOAuthCallbackOptions = {}): UseOAuthCallbackReturn {
  const auth = useContext(AuthContext);
  const [outcome, setOutcome] = useState<CompleteOAuthPopupResult | null>(null);
  const ran = useRef(false);
  const navigated = useRef(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useIsomorphicLayoutEffect(() => {
    if (ran.current) return;
    ran.current = true;
    // completeOAuthPopup is itself idempotent per page load, so a
    // remounted instance gets the same outcome without re-delivering.
    const result = completeOAuthPopup(optionsRef.current);
    setOutcome(result);
    optionsRef.current.onComplete?.(result);
  }, []);

  const authLoading = auth?.loading ?? false;
  const authError = auth?.oauthError ?? null;

  let status: OAuthCallbackStatus = 'processing';
  let error: string | null = null;
  if (outcome) {
    if (outcome.result.kind === 'error') {
      status = 'error';
      error = outcome.result.error;
    } else if (outcome.mode === 'popup') {
      status = 'delivered';
    } else if (!auth) {
      status = 'idle';
    } else if (authLoading) {
      status = 'processing';
    } else if (outcome.mode === 'redirect' && authError) {
      status = 'error';
      error = authError;
    } else {
      status = 'redirecting';
    }
  }

  useEffect(() => {
    if (status !== 'redirecting' || navigated.current) return;
    const { redirectTo = '/', navigate } = optionsRef.current;
    if (redirectTo === null) return;
    navigated.current = true;
    if (navigate) {
      navigate(redirectTo);
    } else if (typeof window !== 'undefined' && window.location) {
      window.location.replace(redirectTo);
    }
  }, [status]);

  return { status, error, outcome };
}

export interface OAuthCallbackProps extends UseOAuthCallbackOptions {
  /** Render prop for custom UI. Receives the current status. */
  children?: (state: UseOAuthCallbackReturn) => ReactNode;
  className?: string;
}

const MESSAGES: Record<OAuthCallbackStatus, string> = {
  processing: 'Completing sign in…',
  delivered: 'Sign-in complete. You can close this window.',
  redirecting: 'Signed in. Redirecting…',
  error: 'Sign in failed.',
  idle: 'Nothing to complete here.',
};

export function OAuthCallback({ children, className, ...options }: OAuthCallbackProps): React.ReactElement {
  const state = useOAuthCallback(options);

  if (children) {
    return <>{children(state)}</>;
  }

  const canClose = state.status === 'delivered' || state.status === 'error';
  return (
    <div className={className} role="status" aria-live="polite" data-oauth-status={state.status}>
      <p>{MESSAGES[state.status]}</p>
      {state.error ? <p data-oauth-error="">{state.error}</p> : null}
      {canClose ? (
        <button type="button" onClick={() => { try { window.close(); } catch { /* ignore */ } }}>
          Close this window
        </button>
      ) : null}
    </div>
  );
}

export default OAuthCallback;
