# Changelog

## 1.3.1

### Fixed
- **Popup `<OAuthCallback />` inside `<AuthProvider>` no longer races opener `localStorage` tokens.** `AuthProvider` now skips its mount-time `checkAuth()` call when `<OAuthCallback />` already completed in `'popup'` mode, preventing the closing popup window from clearing tokens written by the opener.
- **`<OAuthCallback />` stays idle when visited with no OAuth parameters.** When mounted inside an `<AuthProvider>` with `mode === 'none'`, it reports `'idle'` rather than redirecting.
- **`AuthClient` sends `config.customHeaders` on `/token/refresh` requests.** Custom headers (such as tenant or request-tracking headers) are now included during token refresh just as in other requests.

## 1.3.0

### Added
- `AuthClient.establishSession(response)`: persists a login, signup, `/verify-mfa` or `/oauth/exchange` response and schedules proactive refresh, for use without `<AuthProvider>` (vanilla JS, workers, other frameworks). `login()` and friends only make the request. Returns `'session'`, `'mfa_required'` or `'none'`.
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
- Logout is broadcast to other tabs of the same origin, and login is too (other tabs re-check their session).
- `AuthError` (`status`, `code`, `details`) thrown by every AuthClient call, built from the server's `code` /
  `error_code` / `error` and `message` / `msg` / `error`; `isAuthError()`.
- MFA ticket flow (flask-headless-auth 0.3.0): `useAuth().mfaPending`, `verifyMfa(code)`, `cancelMfa()`,
  `AuthClient.verifyMfa({ token, mfaTicket, email? })`, hook `onMfaRequired`. login(), signup(), the popup helpers and
  redirect returns report `{ success: false, mfaRequired: true, mfaTicket }`. OAuth results carrying
  `mfa_required` + `mfa_ticket` (URL, popup message, or `/oauth/exchange` response) are handled.
- Proactive refresh from `expires_in` / `access_token_expires_at` (0.3.0 sends them in every delivery mode, including
  cookies only): `AuthClient.scheduleRefreshFromResponse()`, `ensureRefreshScheduled()`, `hasRefreshScheduled()`.
  `tokenRefreshInterval` (previously dead config) is the fallback when the lifetime is unknown.
- `AuthClient.dispose()` / `activate()` / `isActive()`, `checkAuthDetailed()`, `getUser({ skipRefresh })`,
  `getOAuthLoginPath()`, `getLogger()`; `MAX_TIMEOUT_MS`.
- Any OAuth provider id: `loginWithProvider(provider, { returnTo, params })`,
  `loginWithProviderPopup(provider, { callbackPath, params, fallbackToRedirect })`, endpoint template
  `endpoints.oauthLogin` (default `/login/{provider}`). googleLogin* / microsoftLogin* remain.
- Hooks `onLogout({ source: 'local' | 'remote' | 'expired' })` and `onSessionExpired`; `afterLogout` receives `{ source }`.
- Config `storageNamespace`, `logger`, and `logLevel: 'silent'`.
- `AuthProvider` prop `navigate`; generics `AuthProvider<TUser>`, `useAuth<TUser>()`, `AuthClient<TUser>`,
  `HookHandlers<TUser>`; typed `storageAdapter`.
- `waitForPopupResult` options `signal` and `onMfa`; its handlers may return a `PopupResult`.
- `rememberOAuthRedirect()` and `sanitizeReturnTo()` exports; `completeOAuthPopup()` mode `'rejected'` and `returnTo`;
  `<OAuthCallback />` status `'mfa_required'`.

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
- Login CSRF: URL results (`?access_token=`, `#access_token=`, `?oauth_code=`, MFA tickets) were accepted on any page.
  Every OAuth start now carries an `oauth_nonce` (popup and redirect; redirect nonces are kept in sessionStorage) and
  URL results are accepted only when the nonce matches. Non-matching results are scrubbed and ignored.
- `verifyMfa` sent the code as `mfa_token`, which the server rejects; it now sends `token` (plus `mfa_ticket`), and
  completes cookie-mode sessions (it used to finish only when tokens were in the body).
- `login()` / `signup()` reported success with no session and fired `afterLogin` / `afterSignup` with `user` undefined.
- Proactive refresh never ran in the default cookie setup (no readable token), and a cookie-mode refresh response
  ended the chain.
- Timer delays above 2^31-1 ms (a token living longer than ~24.8 days) fired after ~1 ms and looped; every delay is
  now clamped.
- Unmounting AuthProvider (or rebuilding its client) left a live refresh chain: an in-flight refresh re-armed its timer.
- `waitForPopupResult` accepted `message` events from any same-origin window. It now requires `event.source` to be
  the popup; legacy nonce-less messages additionally need the expected origin.
- The popup callback page broadcast before writing localStorage, so the opener could remove the entry before the
  write landed and leave the result (possibly tokens) behind. Storage is written first, the opener removes the entry
  again after a second, and stale entries are collected when AuthProvider mounts.
- `'use client'` was on every bundle including `./core` and `./native`; only the main entry has it now. All entries are
  built together with code splitting, so `AuthClient` from `.` and `./core` is the same class.
- Starting a second popup login left the first promise pending for five minutes; it now resolves `popup_superseded`.
- The popup-blocked fallback dropped `customParams`; `googleLogin('/dashboard')` never navigated to `/dashboard`.
- An anonymous page load made two `/token/refresh` calls; a body-only bearer login spent a pointless cookie refresh
  first; a tab waiting on another tab's refresh reported success without checking (it now reads the other tab's
  published outcome, or the stored token, and refreshes itself if neither tells it anything).
- Cross-tab logout fired no hooks in the other tabs.
- Debug logging printed request options including plaintext passwords; request bodies are now redacted.
- `logLevel` was ignored and AuthProvider logged with unconditional `console.log`.
- An inline `hooks={{...}}` or `storageAdapter={new ...}` rebuilt internals every render; the context value is memoized.
- package.json `exports` pointed both `import` and `require` types at `.d.ts`; ESM now gets `.d.mts`.
- On flask-headless-auth 0.2.x an MFA account's login (`{ message: 'MFA token sent...' }`, no `mfa_required`) was
  reported as `session_not_established` after a pointless `/user/@me` probe; it now raises an email-based
  `mfaPending` challenge that `verifyMfa(code)` completes.
- `changeEmail()` in localStorage mode probed the session with the stale pre-change bearer token, so the re-issued
  tokens were discarded and the user was left signed out (0.2.x rejects the old-email token). Stored tokens are now
  dropped first, as `login()` does, and the returned user is the loaded (transformed) one.

### Changed (upgrade notes)
- Requires flask-headless-auth 0.3.0 for MFA tickets and `expires_in`, but degrades gracefully on 0.2.x (email-based
  MFA verification; `tokenRefreshInterval` for cookie-mode proactive refresh).
- OAuth started outside the library (hand-built `/login/<provider>` links) no longer completes: the result has no
  nonce. Use `googleLogin()`, `loginWithProvider()` or the popup helpers.
- Hand-written callback pages should switch to `<OAuthCallback />`. The legacy nonce-less `oauth-tokens` message is
  still accepted from inside the popup (same origin, `event.source === popup`), but the "no opener, redirect to
  `/?access_token=`" fallback is rejected.
- `googleLogin(path)` / `microsoftLogin(path)` no longer add `?redirect=path`; the library navigates to `path` after the
  login completes (`navigate` prop for router navigation; same-origin relative paths only).
- `login()` and `signup()` return `success: false` with `code: 'session_not_established'` when no session results;
  signup adds `accountCreated`. Hooks fire only on success, with the loaded user.
- `AuthClient` errors are `AuthError` and `.message` is the server's human message (was `Request failed (status): ...`).
- Default `logLevel: 'warn'` is honoured, so informational console output is gone.
- The no-expiry fallback refresh delay is `tokenRefreshInterval` (default 55 min) instead of a hard-coded 50 min.
- `react-dom` is an optional peer dependency; `sideEffects: false`.
- Deprecated (never read by the library): `enableGoogle`, `enableMicrosoft`, `googleClientId`, `microsoftClientId`,
  `enablePostHog`, `posthogApiKey`. The "googleClientId not provided" warnings are removed.
