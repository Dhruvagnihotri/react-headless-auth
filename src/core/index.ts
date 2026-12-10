/**
 * Core exports - Framework-agnostic authentication logic
 * Can be used in any JavaScript environment
 */

export { AuthClient, MAX_TIMEOUT_MS } from './AuthClient';
export type { CheckAuthResult, VerifyMfaInput } from './AuthClient';
export { AuthError, isAuthError } from './errors';
export type { AuthErrorOptions } from './errors';
export { createLogger } from './logger';
export type { ResolvedLogger } from './logger';
export { RBACClient } from './RBACClient';
export { AdminClient } from './AdminClient';
export { TokenStorage, LocalStorageAdapter } from './TokenStorage';
export type { TokenStorageOptions } from './TokenStorage';
export type { RefreshFailureReason } from './AuthClient';
export { AsyncStorageAdapter } from './AsyncStorageAdapter';
export type { AsyncStorageInterface } from './AsyncStorageAdapter';
export { completeOAuthPopup } from './completeOAuthPopup';
export type { CompleteOAuthPopupOptions, CompleteOAuthPopupResult, OAuthCallbackMode } from './completeOAuthPopup';
export { parseOAuthCallbackUrl, stripOAuthParams, scrubOAuthParamsFromLocation } from './oauthUrl';
export type { OAuthUrlResult, ParsedOAuthUrl } from './oauthUrl';
export { waitForPopupResult } from './waitForPopupResult';
export type { PopupResult, PopupHandle, WaitForPopupOptions } from './waitForPopupResult';
export {
  generateOAuthNonce,
  rememberOAuthRedirect,
  sanitizeReturnTo,
  OAUTH_MESSAGE_TYPE,
  OAUTH_BROADCAST_CHANNEL,
  OAUTH_STORAGE_PREFIX,
  OAUTH_NONCE_PARAM,
} from './oauthChannel';
export type { OAuthPopupMessage, PendingOAuthRedirect } from './oauthChannel';
export * from './types';
