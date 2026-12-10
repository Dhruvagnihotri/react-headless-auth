/**
 * React Context for Authentication
 */

import { createContext } from 'react';
import type {
  User,
  AuthConfig,
  AuthResponse,
  OAuthProvidersResponse,
  MfaChallenge,
  AuthActionResult,
  SignupResult,
  OAuthProvider,
  OAuthRedirectOptions,
  OAuthPopupOptions,
} from '../core/types';

/** What the popup login helpers resolve with. */
export interface OAuthPopupResult {
  success: boolean;
  error?: string;
  /** The account needs a second factor; call verifyMfa(code). */
  mfaRequired?: boolean;
  mfaTicket?: string;
}

/** verifyMfa: the 1.3 one-argument form uses the pending challenge; the 1.2.x (email, code) form still works. */
export interface VerifyMfaFn<TUser = User> {
  /** Answer the pending challenge (`mfaPending`). Never throws. */
  (code: string): Promise<AuthActionResult<TUser>>;
  /** 1.2.x form: resolves with the raw server response and throws on failure. Now also completes cookie-mode sessions. */
  (email: string, mfaToken: string): Promise<AuthResponse>;
}

export interface AuthContextValue<TUser = User> {
  // State
  isAuthenticated: boolean;
  loading: boolean;
  isRefreshingToken: boolean;
  user: TUser | null;
  /**
   * A second-factor challenge waiting for verifyMfa(code), or null. Set by
   * login(), signup() and OAuth results that need MFA.
   */
  mfaPending: MfaChallenge | null;

  /** Resolved config (for child hooks to derive URLs) */
  config: Required<AuthConfig>;
  
  // Actions
  /** `success` is true only once a session exists. MFA accounts resolve `{ success: false, mfaRequired: true, mfaTicket }`. */
  login: (email: string, password: string) => Promise<AuthActionResult<TUser>>;
  /** Like login(). `accountCreated` tells a created-but-not-signed-in account apart from a rejected signup. */
  signup: (credentials: any) => Promise<SignupResult<TUser>>;
  logout: () => Promise<{ success: boolean; error?: string }>;
  refreshUser: () => Promise<TUser | null>;
  refreshAccessToken: () => Promise<boolean>;
  updateUser: (userData: Partial<TUser>) => Promise<{ success: boolean; error?: string; user?: Partial<TUser> }>;
  updatePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  requestPasswordReset: (email: string) => Promise<{ message: string }>;
  resetPassword: (token: string, newPassword: string) => Promise<{ message: string }>;
  resendVerificationEmail: () => Promise<{ message: string }>;
  uploadProfilePicture: (file: File | Blob) => Promise<{ message: string; url?: string }>;
  changeEmail: (newEmail: string, password: string) => Promise<{ success: boolean; error?: string; message?: string; user?: TUser }>;
  deleteAccount: (password?: string) => Promise<{ success: boolean; error?: string; message?: string }>;
  verifyMfa: VerifyMfaFn<TUser>;
  /** Drop the pending MFA challenge (e.g. the user backs out). */
  cancelMfa: () => void;
  /** Full-page redirect to Google. `redirectPath` (same-origin path) is navigated to after the login completes. */
  googleLogin: (redirectPath?: string) => void;
  /** Full-page redirect to Microsoft. `redirectPath` (same-origin path) is navigated to after the login completes. */
  microsoftLogin: (redirectPath?: string) => void;
  googleLoginPopup: (callbackPath?: string, customParams?: Record<string, string>) => Promise<OAuthPopupResult>;
  microsoftLoginPopup: (callbackPath?: string, customParams?: Record<string, string>) => Promise<OAuthPopupResult>;
  /** Full-page redirect login with any provider the backend serves (`/login/<provider>` by default). */
  loginWithProvider: (provider: OAuthProvider, options?: OAuthRedirectOptions) => void;
  /** Popup login with any provider the backend serves. Starting a new popup login cancels the previous one (`error: 'popup_superseded'`). */
  loginWithProviderPopup: (provider: OAuthProvider, options?: OAuthPopupOptions) => Promise<OAuthPopupResult>;
  checkAuth: () => Promise<void>;
  
  /**
   * Get access token for making authenticated API calls
   * Returns token string for localStorage mode, or null for cookie mode
   * 
   * Usage:
   * ```typescript
   * const { getAccessToken } = useAuth();
   * const token = await getAccessToken();
   * 
   * // Make API call
   * const response = await fetch('/api/data', {
   *   headers: token ? { Authorization: `Bearer ${token}` } : {},
   *   credentials: 'include' // Always include for cookie mode
   * });
   * ```
   */
  getAccessToken: (options?: { forceRefresh?: boolean }) => Promise<string | null>;

  /**
   * Error code from the most recent full-page OAuth redirect return
   * (`?error=` from the backend, or a failed code exchange), or null.
   * Popup logins report errors through their returned promise instead.
   */
  oauthError: string | null;
  /** Reset `oauthError` to null (e.g. after showing it). */
  clearOAuthError: () => void;
  /** GET {apiPrefix}/oauth/providers (flask-headless-auth >= 0.3.0). */
  getOAuthProviders: () => Promise<OAuthProvidersResponse>;
}

export const AuthContext = createContext<AuthContextValue<any> | undefined>(undefined);

export default AuthContext;
