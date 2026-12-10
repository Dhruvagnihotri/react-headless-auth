/**
 * Default configuration values
 */

import type { AuthConfig, AuthEndpoints } from '../core/types';

export const DEFAULT_AUTH_CONFIG: Partial<AuthConfig> = {
  apiPrefix: '/api/auth',
  storageStrategy: 'cookie-first',
  tokenRefreshInterval: 55 * 60 * 1000, // 55 minutes
  enableProactiveRefresh: true,
  enableGoogle: false,
  enableMicrosoft: false,
  enablePostHog: false,
  rbac: {
    rbacPrefix: '/api/rbac',
    autoFetchPermissions: true,
    permissionCacheTTL: 5 * 60 * 1000, // 5 minutes
  },
  debug: false,
  logLevel: 'warn',
  storageNamespace: '',
  customHeaders: {},
};

export const DEFAULT_ENDPOINTS: AuthEndpoints = {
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
