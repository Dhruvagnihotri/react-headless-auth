/**
 * React Native entry: `@headlesskits/react-headless-auth/native`.
 *
 * package.json has always advertised this subpath, but no source file or
 * build entry existed for it, so importing it failed with "module not
 * found". It re-exports the AsyncStorage adapter plus the framework-agnostic
 * core, none of which touch the DOM.
 */
export { AsyncStorageAdapter } from '../core/AsyncStorageAdapter';
export type { AsyncStorageInterface } from '../core/AsyncStorageAdapter';
export { AuthClient } from '../core/AuthClient';
export { TokenStorage } from '../core/TokenStorage';
export { AuthError, isAuthError } from '../core/errors';
export type { StorageAdapter, StorageStrategy, AuthConfig, AuthTokens, AuthResponse, User } from '../core/types';
