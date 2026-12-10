/**
 * Extensibility Hooks System
 * Allows users to inject custom logic at lifecycle points
 */

import type { User, AuthConfig, MfaChallenge } from '../core/types';
import type { AuthClient } from '../core/AuthClient';
import type { TokenStorage } from '../core/TokenStorage';

export type AuthHook =
  | 'beforeLogin'
  | 'afterLogin'
  | 'onLoginError'
  | 'beforeSignup'
  | 'afterSignup'
  | 'onSignupError'
  | 'beforeLogout'
  | 'afterLogout'
  | 'onLogoutError'
  | 'beforeTokenRefresh'
  | 'afterTokenRefresh'
  | 'onTokenRefreshError'
  | 'beforePasswordUpdate'
  | 'afterPasswordUpdate'
  | 'onPasswordUpdateError'
  | 'beforeUserUpdate'
  | 'afterUserUpdate'
  | 'onUserUpdateError'
  | 'onAuthError'
  | 'transformUser'
  | 'onLogout'
  | 'onSessionExpired'
  | 'onMfaRequired';

/**
 * Why a session ended:
 * - 'local': logout() or deleteAccount() in this tab.
 * - 'remote': another tab of this origin logged out.
 * - 'expired': the refresh token was rejected (session timed out or was revoked).
 */
export type LogoutSource = 'local' | 'remote' | 'expired';

export interface HookContext {
  config: AuthConfig;
  storage: TokenStorage;
  client: AuthClient<any>;
}

export type HookHandler<T = any> = (
  data: T,
  context: HookContext
) => void | Promise<void> | T | Promise<T>;

export interface HookHandlers<TUser = User> {
  beforeLogin?: HookHandler<{ email: string }>;
  /** Fires only once a session exists. `user` is the loaded (and transformed) user. */
  afterLogin?: HookHandler<{ user: TUser; tokens?: any; method?: 'password' | 'oauth' | 'mfa' }>;
  onLoginError?: HookHandler<{ email: string; error: Error }>;
  beforeSignup?: HookHandler<{ email: string; [key: string]: any }>;
  /** Fires only once a session exists. */
  afterSignup?: HookHandler<{ user: TUser; tokens?: any }>;
  onSignupError?: HookHandler<{ email: string; error: Error }>;
  beforeLogout?: HookHandler<{}>;
  /** After logout() in this tab (`source: 'local'`) or a logout in another tab (`source: 'remote'`). */
  afterLogout?: HookHandler<{ source?: LogoutSource }>;
  onLogoutError?: HookHandler<{ error: Error }>;
  beforeTokenRefresh?: HookHandler<{}>;
  afterTokenRefresh?: HookHandler<{ success: boolean }>;
  onTokenRefreshError?: HookHandler<{ error: Error }>;
  beforePasswordUpdate?: HookHandler<{}>;
  afterPasswordUpdate?: HookHandler<{}>;
  onPasswordUpdateError?: HookHandler<{ error: Error }>;
  beforeUserUpdate?: HookHandler<{ data: any }>;
  afterUserUpdate?: HookHandler<{ user: TUser }>;
  onUserUpdateError?: HookHandler<{ error: Error }>;
  onAuthError?: HookHandler<{ error: Error }>;
  transformUser?: HookHandler<{ user: TUser }>;
  /** Every way a session ends in this tab, with why. */
  onLogout?: HookHandler<{ source: LogoutSource }>;
  /** The session ended because the refresh token was rejected. Also fires onLogout('expired'). */
  onSessionExpired?: HookHandler<{}>;
  /** A login, signup or OAuth result needs a second factor. Call verifyMfa(code). */
  onMfaRequired?: HookHandler<{ challenge: MfaChallenge }>;
}

/**
 * Hook manager for handling lifecycle hooks
 */
export class HookManager {
  private hooks: Map<AuthHook, HookHandler[]> = new Map();
  private context: HookContext;
  private getDynamicHandlers?: () => HookHandlers<any> | undefined;
  private onHandlerError: (...args: unknown[]) => void;

  /**
   * @param getHandlers Optional live source of handlers, read on every
   *   trigger. AuthProvider passes its latest `hooks` prop this way, so an
   *   inline `hooks={{...}}` object never forces a rebuild.
   */
  constructor(
    context: HookContext,
    getHandlers?: () => HookHandlers<any> | undefined,
    onHandlerError: (...args: unknown[]) => void = (...args) => console.error(...args)
  ) {
    this.context = context;
    this.getDynamicHandlers = getHandlers;
    this.onHandlerError = onHandlerError;
  }

  /**
   * Register a hook handler
   */
  register(hook: AuthHook, handler: HookHandler): void {
    if (!this.hooks.has(hook)) {
      this.hooks.set(hook, []);
    }
    this.hooks.get(hook)!.push(handler);
  }

  /**
   * Trigger a hook with data
   */
  async trigger<T>(hook: AuthHook, data: T): Promise<T> {
    const handlers = [...(this.hooks.get(hook) || [])];
    const dynamic = this.getDynamicHandlers?.()?.[hook as keyof HookHandlers];
    if (typeof dynamic === 'function') handlers.push(dynamic as HookHandler);
    let result = data;

    for (const handler of handlers) {
      try {
        const handlerResult = await handler(result, this.context);
        // If handler returns a value (like transformUser), use it
        if (handlerResult !== undefined) {
          result = handlerResult;
        }
      } catch (error) {
        this.onHandlerError(`[HookManager] Hook ${hook} failed:`, error);
        // Continue with other hooks even if one fails
      }
    }

    return result;
  }

  /**
   * Check if a hook has handlers
   */
  hasHandlers(hook: AuthHook): boolean {
    if ((this.hooks.get(hook)?.length ?? 0) > 0) return true;
    return typeof this.getDynamicHandlers?.()?.[hook as keyof HookHandlers] === 'function';
  }

  /**
   * Clear all hooks
   */
  clear(): void {
    this.hooks.clear();
  }
}

export default HookManager;
