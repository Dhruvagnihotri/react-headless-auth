# Changelog

## 1.3.0

### Added
- `completeOAuthPopup()` (core) plus `<OAuthCallback />` and `useOAuthCallback()` (React): a library-owned OAuth
  callback page. It scrubs tokens, codes and errors from the URL before anything else runs, then delivers the result
  over `window.opener.postMessage`, a `BroadcastChannel` and a nonce-namespaced `localStorage` entry, and closes the popup.
- Popup logins append a random `oauth_nonce` to the callback URL and accept results on all three channels, so they
  complete even when Google/Microsoft COOP nulls `window.opener`. A grace period (`closedGraceMs`, default 2000 ms)
  covers the popup reading as closed while its result is still in flight, and it only starts once the opener has focus
  again (a COOP-severed popup reads as closed while the user is still signing in).
- Support for flask-headless-auth 0.3.0 `AUTHSVC_OAUTH_TOKEN_TRANSPORT`: `#access_token` fragments and single-use
  `?oauth_code` exchanged via `AuthClient.exchangeOAuthCode()` (`POST /oauth/exchange`, deduped per code so StrictMode
  never spends it twice). Legacy `?access_token=` still works.
- `AuthClient.getOAuthProviders()` (`GET /oauth/providers`), `AuthClient.getLastRefreshFailure()`.
- `useAuth()`: `oauthError`, `clearOAuthError()`, `getOAuthProviders()`.
- New endpoint config keys `oauthExchange` and `oauthProviders`.
- Logout is broadcast to other tabs of the same origin.

### Fixed
- Redirect-flow OAuth tokens are scrubbed from the URL synchronously, before any await (they used to survive an
  `await storage.clearTokens()` first).
- `./core` and `./native` subpath exports now resolve (the build emitted `dist/core.*` and no native entry).
- A transient refresh failure (network error, 5xx) no longer wipes stored tokens and logs the user out.
- A refresh still in flight at logout no longer writes fresh tokens back into storage.
- Logout clears local state even when the server call fails.
- Inline `config={{...}}` literals no longer rebuild AuthClient on every parent render (which silently cancelled
  proactive refresh).
- `fetchUserData` no longer recurses forever when refresh succeeds but `/user/@me` keeps returning 401.
- A login/OAuth session whose user cannot be loaded no longer leaves `isAuthenticated` true with `user` null, and
  popup logins report failure in that case.
- Cross-tab refresh waiting: shared by concurrent callers, polls the lock (no 10s stall on a missed storage event),
  and reschedules proactive refresh from the token the other tab stored.
- `createAuthFetch`: no refresh/retry for aborted requests, `Request` inputs are cloned per attempt and keep their
  headers, one-shot stream bodies are not retried.
- `TokenStorage` treats a throwing adapter read as empty and falls back to per-key removal if `clear()` fails;
  `AsyncStorageAdapter` works without `multiRemove`.
- `useUser().isLoading` now reflects the auth check (it was `user === null`, so signed-out visitors were "loading" forever).
- `useRole` falls back to `user.role.permissions` and treats `role_id: 0` as a role.
