import { describe, it, expect, vi } from 'vitest';
import { TokenStorage } from '../TokenStorage';
import { AsyncStorageAdapter } from '../AsyncStorageAdapter';
import type { StorageAdapter } from '../types';

function memoryAsyncStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: vi.fn(async (k: string) => data.get(k) ?? null),
    setItem: vi.fn(async (k: string, v: string) => { data.set(k, v); }),
    removeItem: vi.fn(async (k: string) => { data.delete(k); }),
  };
}

describe('TokenStorage with async and failing adapters', () => {
  it('treats a throwing adapter read as "no value" instead of crashing auth checks', async () => {
    const adapter: StorageAdapter = {
      getItem: async () => { throw new Error('native module unavailable'); },
      setItem: async () => {},
      removeItem: async () => {},
      clear: async () => {},
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const storage = new TokenStorage('cookie-first', adapter);
    await expect(storage.getAccessToken()).resolves.toBeNull();
    await expect(storage.shouldUseLocalStorage()).resolves.toBe(false);
    warn.mockRestore();
  });

  it('falls back to per-key removal when clear() fails, so logout never leaves tokens behind', async () => {
    const data = new Map<string, string>([['auth_access_token', 'a'], ['auth_refresh_token', 'r']]);
    const adapter: StorageAdapter = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => { data.set(k, v); },
      removeItem: (k) => { data.delete(k); },
      clear: () => { throw new Error('clear not supported'); },
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await new TokenStorage('cookie-first', adapter).clearTokens();
    expect(data.size).toBe(0);
    warn.mockRestore();
  });
});

describe('AsyncStorageAdapter', () => {
  it('round-trips tokens through an async store', async () => {
    const store = memoryAsyncStorage();
    const storage = new TokenStorage('localStorage-only', new AsyncStorageAdapter(store as any));
    await storage.setTokens('a', 'r');
    expect(await storage.getAccessToken()).toBe('a');
    expect(await storage.getRefreshToken()).toBe('r');
    expect(await storage.shouldUseLocalStorage()).toBe(true);
  });

  it('clears without multiRemove (stores that do not implement it)', async () => {
    const store = memoryAsyncStorage();
    const adapter = new AsyncStorageAdapter(store as any);
    const storage = new TokenStorage('localStorage-only', adapter);
    await storage.setTokens('a', 'r');
    await storage.clearTokens();
    expect(store.data.size).toBe(0);
  });

  it('falls back to removeItem when multiRemove rejects', async () => {
    const store = { ...memoryAsyncStorage(), multiRemove: vi.fn(async () => { throw new Error('nope'); }) };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const storage = new TokenStorage('localStorage-only', new AsyncStorageAdapter(store as any));
    await storage.setTokens('a', 'r');
    await storage.clearTokens();
    expect(store.data.size).toBe(0);
    err.mockRestore();
  });
});
