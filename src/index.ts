'use client';
/**
 * @headlesskit/react-auth
 * Production-ready, headless authentication with RBAC for React
 * 
 * @packageDocumentation
 */

// Main React exports
export { AuthProvider } from './react/AuthProvider';
export type { AuthProviderProps } from './react/AuthProvider';
export { useAuth, useUser, useSession, useRole, useSessions, useAuditLogs, useAdmin } from './react/hooks';
export type { UseRoleReturn, UseSessionsReturn, Session, UseAuditLogsReturn, AuditLog, ActivityLog, UseAdminReturn, UseAdminConfig } from './react/hooks';
export type { AuthContextValue, OAuthPopupResult, VerifyMfaFn } from './react/AuthContext';

// RBAC Components
export { PermissionGate, RoleGate, SessionManager, AuditLogViewer } from './react/components';
export type { PermissionGateProps } from './react/components';

// OAuth callback page helpers (popup and redirect flows)
export { OAuthCallback, useOAuthCallback } from './react/components';
export type { OAuthCallbackProps, UseOAuthCallbackOptions, UseOAuthCallbackReturn, OAuthCallbackStatus } from './react/components';
export { completeOAuthPopup } from './core/completeOAuthPopup';
export type { CompleteOAuthPopupOptions, CompleteOAuthPopupResult, OAuthCallbackMode } from './core/completeOAuthPopup';
export { parseOAuthCallbackUrl, stripOAuthParams, scrubOAuthParamsFromLocation } from './core/oauthUrl';
export type { OAuthUrlResult, ParsedOAuthUrl } from './core/oauthUrl';
export { waitForPopupResult } from './core/waitForPopupResult';
export type { PopupResult, PopupHandle, WaitForPopupOptions } from './core/waitForPopupResult';
export {
  generateOAuthNonce,
  rememberOAuthRedirect,
  sanitizeReturnTo,
  OAUTH_MESSAGE_TYPE,
  OAUTH_BROADCAST_CHANNEL,
  OAUTH_STORAGE_PREFIX,
  OAUTH_NONCE_PARAM,
} from './core/oauthChannel';
export type { OAuthPopupMessage, PendingOAuthRedirect } from './core/oauthChannel';

// Core exports (for advanced users)
export { AuthClient, MAX_TIMEOUT_MS } from './core/AuthClient';
export type { RefreshFailureReason, CheckAuthResult, VerifyMfaInput } from './core/AuthClient';
export { AuthError, isAuthError } from './core/errors';
export type { AuthErrorOptions } from './core/errors';
export { createLogger } from './core/logger';
export type { AuthLogger, LogLevel, ResolvedLogger } from './core/logger';
export { RBACClient } from './core/RBACClient';
export { AdminClient } from './core/AdminClient';
export { TokenStorage, LocalStorageAdapter } from './core/TokenStorage';
export type { TokenStorageOptions } from './core/TokenStorage';
export { AsyncStorageAdapter } from './core/AsyncStorageAdapter';
export type { AsyncStorageInterface } from './core/AsyncStorageAdapter';
export type {
  AdminClientConfig,
  AdminUser,
  ListUsersParams,
  ListUsersResponse,
  GetUserResponse,
  CreateUserInput,
  BanUserInput,
  AdminSession,
} from './core/AdminClient';

// Types
export type {
  User,
  Role,
  Permission,
  CreateRoleInput,
  UpdateRoleInput,
  CreatePermissionInput,
  RBACConfig,
  AdminConfig,
  AuditConfig,
  AuthTokens,
  LoginCredentials,
  SignupCredentials,
  AuthResponse,
  UpdateUserData,
  AuthConfig,
  AuthEndpoints,
  StorageStrategy,
  StorageAdapter,
  OAuthProvidersResponse,
  MfaChallenge,
  AuthActionResult,
  SignupResult,
  OAuthProvider,
  OAuthRedirectOptions,
  OAuthPopupOptions,
} from './core/types';

// Extensibility
export { HookManager } from './extensibility/hooks';
export type { AuthHook, HookHandler, HookHandlers, HookContext, LogoutSource } from './extensibility/hooks';

// Configuration
export { validateConfig, ConfigValidationError } from './config/validator';
export { DEFAULT_AUTH_CONFIG, DEFAULT_ENDPOINTS } from './config/defaults';

// Helpers
export { createAuthFetch, useAuthFetch } from './helpers/fetchWithAuth';
export type { FetchWithAuthOptions } from './helpers/fetchWithAuth';
