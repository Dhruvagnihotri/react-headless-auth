/**
 * Configuration validation
 */

import type { AuthConfig } from '../core/types';
import { DEFAULT_AUTH_CONFIG } from './defaults';

export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigValidationError';
  }
}

/**
 * Validate and normalize configuration
 */
export function validateConfig(config: Partial<AuthConfig>): Required<AuthConfig> {
  // Validate required fields
  if (!config.apiBaseUrl) {
    throw new ConfigValidationError('apiBaseUrl is required');
  }

  // enableGoogle / googleClientId / enablePostHog and friends are accepted
  // for backward compatibility but unused (deprecated in 1.3.0). The old
  // "googleClientId not provided" warnings are gone: the client id lives on
  // the backend, so the warning only ever nagged correct setups.

  if (config.storageNamespace !== undefined && typeof config.storageNamespace !== 'string') {
    throw new ConfigValidationError('storageNamespace must be a string');
  }

  // Derive sibling prefixes from apiPrefix (e.g. /api/mrscribe/auth → /api/mrscribe/rbac)
  const apiPrefix = config.apiPrefix ?? DEFAULT_AUTH_CONFIG.apiPrefix!;
  const basePrefix = apiPrefix.replace(/\/auth$/, '');

  // Merge with defaults
  return {
    ...DEFAULT_AUTH_CONFIG,
    ...config,
    apiBaseUrl: config.apiBaseUrl,
    apiPrefix,
    storageStrategy: config.storageStrategy ?? DEFAULT_AUTH_CONFIG.storageStrategy!,
    tokenRefreshInterval: config.tokenRefreshInterval ?? DEFAULT_AUTH_CONFIG.tokenRefreshInterval!,
    enableProactiveRefresh: config.enableProactiveRefresh ?? DEFAULT_AUTH_CONFIG.enableProactiveRefresh!,
    enableGoogle: config.enableGoogle ?? DEFAULT_AUTH_CONFIG.enableGoogle!,
    enableMicrosoft: config.enableMicrosoft ?? DEFAULT_AUTH_CONFIG.enableMicrosoft!,
    googleClientId: config.googleClientId ?? '',
    microsoftClientId: config.microsoftClientId ?? '',
    enablePostHog: config.enablePostHog ?? DEFAULT_AUTH_CONFIG.enablePostHog!,
    posthogApiKey: config.posthogApiKey ?? '',
    rbac: config.rbac ?? { rbacPrefix: `${basePrefix}/rbac`, autoFetchPermissions: true, permissionCacheTTL: 300000 },
    admin: config.admin ?? { adminPrefix: `${basePrefix}/admin` },
    audit: config.audit ?? { auditPrefix: `${basePrefix}/audit` },
    customHeaders: config.customHeaders ?? DEFAULT_AUTH_CONFIG.customHeaders!,
    endpoints: config.endpoints ?? {},
    debug: config.debug ?? DEFAULT_AUTH_CONFIG.debug!,
    logLevel: config.logLevel ?? DEFAULT_AUTH_CONFIG.logLevel!,
    logger: config.logger ?? (undefined as any),
    storageNamespace: config.storageNamespace ?? '',
  };
}
