/**
 * Token Storage Management
 * Handles smart token storage with cookie-first strategy and localStorage fallback
 * 
 * Strategy:
 * 1. Cookie-First (Default): Uses HttpOnly cookies when available (most secure)
 * 2. localStorage-only: Fallback for when cookies are blocked
 * 3. Auto: Automatically detects and switches based on cookie availability
 */

import type { StorageStrategy, StorageAdapter } from './types';

// Default storage keys
const STORAGE_KEYS = {
  ACCESS_TOKEN: 'auth_access_token',
  REFRESH_TOKEN: 'auth_refresh_token',
  COOKIES_BLOCKED: 'auth_cookies_blocked',
} as const;

type StorageKeys = { ACCESS_TOKEN: string; REFRESH_TOKEN: string; COOKIES_BLOCKED: string };

/**
 * Apply a `storageNamespace` to a key. '' (the default) returns the key
 * unchanged so 1.2.x storage keeps working after an upgrade.
 */
export function namespacedKey(namespace: string | undefined, key: string): string {
  return namespace ? `${namespace}:${key}` : key;
}

function keysFor(namespace?: string): StorageKeys {
  return {
    ACCESS_TOKEN: namespacedKey(namespace, STORAGE_KEYS.ACCESS_TOKEN),
    REFRESH_TOKEN: namespacedKey(namespace, STORAGE_KEYS.REFRESH_TOKEN),
    COOKIES_BLOCKED: namespacedKey(namespace, STORAGE_KEYS.COOKIES_BLOCKED),
  };
}

export interface TokenStorageOptions {
  /** See AuthConfig.storageNamespace. */
  namespace?: string;
  /** Receives storage read/clear warnings. Default console.warn. */
  onWarn?: (...args: unknown[]) => void;
}

/**
 * Browser localStorage adapter
 */
export class LocalStorageAdapter implements StorageAdapter {
  private readonly ownedKeys: string[];

  /**
   * @param keys Keys removed by clear(). Defaults to the un-namespaced token
   *   keys; TokenStorage passes its namespaced keys.
   */
  constructor(keys?: string[]) {
    this.ownedKeys = keys && keys.length ? keys : Object.values(STORAGE_KEYS);
  }

  getItem(key: string): string | null {
    if (typeof window === 'undefined') return null;
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  setItem(key: string, value: string): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(key, value);
    } catch (error) {
      console.error('Failed to set localStorage item:', error);
    }
  }

  removeItem(key: string): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.removeItem(key);
    } catch (error) {
      console.error('Failed to remove localStorage item:', error);
    }
  }

  clear(): void {
    if (typeof window === 'undefined') return;
    try {
      this.ownedKeys.forEach(key => {
        localStorage.removeItem(key);
      });
    } catch (error) {
      console.error('Failed to clear localStorage:', error);
    }
  }
}

/**
 * Main TokenStorage class
 * Manages token persistence with intelligent storage strategy
 */
export class TokenStorage {
  private adapter: StorageAdapter;
  private strategy: StorageStrategy;
  private keys: StorageKeys;
  private warn: (...args: unknown[]) => void;

  constructor(
    strategy: StorageStrategy = 'cookie-first',
    adapter?: StorageAdapter,
    options: TokenStorageOptions = {}
  ) {
    this.strategy = strategy;
    this.keys = keysFor(options.namespace);
    this.adapter = adapter || new LocalStorageAdapter(Object.values(this.keys));
    this.warn = options.onWarn ?? ((...args) => console.warn(...args));
  }

  /** The namespaced key names this storage reads and writes. */
  getKeys(): Readonly<StorageKeys> {
    return this.keys;
  }

  /**
   * Set tokens in storage
   */
  async setTokens(accessToken: string, refreshToken: string): Promise<void> {
    await this.adapter.setItem(this.keys.ACCESS_TOKEN, accessToken);
    await this.adapter.setItem(this.keys.REFRESH_TOKEN, refreshToken);
    // Mark that we're using localStorage (cookies are blocked)
    await this.adapter.setItem(this.keys.COOKIES_BLOCKED, 'true');
  }

  /**
   * Read through the adapter. A custom or async adapter that throws or
   * rejects (storage disabled, AsyncStorage native module error) reads as
   * "no value" instead of crashing every auth check that touches storage.
   * Writes still propagate errors so a failed login can report them.
   */
  private async read(key: string): Promise<string | null> {
    try {
      const value = await this.adapter.getItem(key);
      return value ?? null;
    } catch (error) {
      this.warn('[TokenStorage] Storage read failed:', error);
      return null;
    }
  }

  /**
   * Get access token
   */
  async getAccessToken(): Promise<string | null> {
    return this.read(this.keys.ACCESS_TOKEN);
  }

  /**
   * Get refresh token
   */
  async getRefreshToken(): Promise<string | null> {
    return this.read(this.keys.REFRESH_TOKEN);
  }

  /**
   * Check if cookies are blocked (localStorage mode)
   */
  async areCookiesBlocked(): Promise<boolean> {
    const flag = await this.read(this.keys.COOKIES_BLOCKED);
    return flag === 'true';
  }

  /**
   * Clear all tokens
   */
  async clearTokens(): Promise<void> {
    const removeOwnKeys = async () => {
      for (const key of Object.values(this.keys)) {
        try {
          await this.adapter.removeItem(key);
        } catch {
          // Nothing more we can do.
        }
      }
    };
    try {
      await this.adapter.clear();
      // A custom adapter's clear() only knows the default key names, so
      // namespaced keys are removed explicitly.
      if (this.keys.ACCESS_TOKEN !== STORAGE_KEYS.ACCESS_TOKEN) await removeOwnKeys();
    } catch (error) {
      // Fall back to removing our own keys one by one; never let a failing
      // clear() leave tokens behind on logout.
      this.warn('[TokenStorage] Storage clear failed, removing keys individually:', error);
      await removeOwnKeys();
    }
  }

  /**
   * Check if we should use localStorage
   */
  async shouldUseLocalStorage(): Promise<boolean> {
    if (this.strategy === 'localStorage-only') {
      return true;
    }

    const hasFlag = await this.areCookiesBlocked();
    const hasAccessToken = (await this.getAccessToken()) !== null;
    const hasRefreshToken = (await this.getRefreshToken()) !== null;

    // If flag is set or any token exists in localStorage, use localStorage mode
    return hasFlag || hasAccessToken || hasRefreshToken;
  }

  /**
   * Get storage strategy
   */
  getStrategy(): StorageStrategy {
    return this.strategy;
  }
}

export default TokenStorage;
