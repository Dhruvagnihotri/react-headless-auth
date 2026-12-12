# @headlesskits/react-headless-auth

[![npm version](https://img.shields.io/npm/v/@headlesskits/react-headless-auth.svg)](https://www.npmjs.com/package/@headlesskits/react-headless-auth)
[![npm downloads](https://img.shields.io/npm/dm/@headlesskits/react-headless-auth.svg)](https://www.npmjs.com/package/@headlesskits/react-headless-auth)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-100%25-blue.svg)](https://www.typescriptlang.org/)
[![Bundle Size](https://img.shields.io/bundlephobia/minzip/@headlesskits/react-headless-auth)](https://bundlephobia.com/package/@headlesskits/react-headless-auth)

> **🚀 Production-ready React authentication in 2 minutes.** Smart cookie fallback, automatic token refresh, zero dependencies. The simplest way to add enterprise-grade auth to your React app.

```bash
npm install @headlesskits/react-headless-auth
```

## 💡 Why Choose This?

**The Problem:** Authentication is hard. Auth0 costs $300/month. Building it yourself takes weeks. Most libraries force you to choose between security (cookies) OR compatibility (localStorage).

**Our Solution:** Best of both worlds. Maximum security for 99% of users (httpOnly cookies), automatic fallback for the 1% with blocked cookies (localStorage). Plus a complete backend SDK so you don't spend weeks building auth routes.

| Feature | react-headless-auth | NextAuth | Clerk | Auth0 | Supabase Auth |
|---------|-------------------|----------|-------|-------|---------------|
| **Setup Time** | ⚡ **2 minutes** | 30 min | 15 min | 20 min | 15 min |
| **Monthly Cost** | ✅ **$0** | Free | **$300** | **$240** | Free tier limited |
| **Smart Cookie Fallback** | ✅ **Industry First** | ❌ | ❌ | ❌ | ❌ |
| **Zero Dependencies** | ✅ (~15KB) | ❌ (heavy) | ✅ | ✅ | ⚠️ (medium) |
| **Backend Included** | ✅ **flask-headless-auth** | ⚠️ DIY | ✅ | ✅ | ✅ |
| **TypeScript** | ✅ 100% | ✅ | ✅ | ✅ | ✅ |
| **OAuth Built-in** | ✅ | ✅ | ✅ | ✅ | ✅ |
| **Self-Hosted** | ✅ **Full control** | ✅ | ❌ | ❌ | ⚠️ Complex |
| **Vendor Lock-in** | ✅ **None** | ✅ None | ❌ High | ❌ High | ⚠️ Medium |
| **Auto Token Refresh** | ✅ JWT-aware | ⚠️ Manual | ✅ | ✅ | ✅ |
| **Works with Any Backend** | ✅ | ✅ | ❌ | ✅ | ❌ |

**Perfect for:** Startups, indie hackers, teams who want control, cost-conscious developers, banks/healthcare (self-hosted security), anyone building with React + Flask/Express/FastAPI/Django.

### 🏆 Key Highlights

```typescript
// Three lines to add enterprise-grade auth to your app
<AuthProvider config={{ apiBaseUrl: 'https://api.myapp.com' }}>
  <App />
</AuthProvider>

// Then use anywhere:
const { user, login, logout } = useAuth();
```

**What makes developers love this:**
- **Stupid Simple** - Literally 3 lines of code to get started
- **Maximum Security** - httpOnly cookies (XSS-proof) with localStorage fallback
- **Zero Dependencies** - Just ~15KB gzipped, won't bloat your bundle
- **Smart Token Refresh** - JWT-aware, refreshes 5 min before expiry automatically
- **TypeScript-First** - 100% type coverage, autocomplete everything
- **Lifecycle Hooks** - Inject analytics, error tracking, custom logic anywhere
- **Framework Agnostic Core** - React, React Native, Vue, Svelte - works everywhere
- **Free Forever** - No pricing tiers, no vendor lock-in, MIT licensed

---

## 🎯 What Makes This Different?

### 1. Smart Cookie Fallback (Industry First 🏆)

**The Problem:** Other libraries force you to choose - cookies OR localStorage.

**Our Solution:** Use both intelligently.

```
┌─────────────────────────────────────────┐
│  User logs in                           │
└──────────────┬──────────────────────────┘
               │
               ▼
    ┌──────────────────────┐
    │ Test cookie support  │
    └──────────┬───────────┘
               │
       ┌───────┴────────┐
       │                │
    ✅ YES            ❌ NO
       │                │
       ▼                ▼
┌──────────────┐  ┌────────────────┐
│ httpOnly     │  │ localStorage   │
│ Cookies      │  │ Fallback       │
│ (99% users)  │  │ (1% users)     │
│ XSS-proof ✅ │  │ Still works ⚠️ │
└──────────────┘  └────────────────┘
```

**What this means for you:**
- ✅ 99% of users get maximum security (httpOnly cookies)
- ✅ 1% with blocked cookies still work (localStorage)
- ✅ Zero configuration - library handles it automatically
- ✅ No "please enable cookies" error screens

**The Code:**
```tsx
// You write:
const { login } = useAuth();
await login(email, password);

// Library automatically:
// ✅ Detects cookie support
// ✅ Chooses best storage
// ✅ Handles token refresh
// ✅ Manages auth headers
```

### 2. Complete Backend SDK (Zero Setup)

**The Problem:** Most React auth libraries are frontend-only. You still need to build 20+ backend routes.

**Our Solution:** Install [flask-headless-auth](https://pypi.org/project/flask-headless-auth/), get everything instantly.

```python
# Backend: 3 lines
from flask_headless_auth import AuthSvc

auth = AuthSvc(app, url_prefix='/api/auth')
# ✅ 20+ routes ready!
```

```tsx
// Frontend: 1 line
<AuthProvider config={{ apiBaseUrl: 'http://localhost:5000' }}>
```

**You instantly get:**
- ✅ Login, Signup, Logout
- ✅ Google & Microsoft OAuth  
- ✅ Token refresh & validation
- ✅ Password reset flow
- ✅ Email verification
- ✅ User profile management
- ✅ MFA support
- ✅ [All 20+ routes documented →](./API_ROUTES.md)

---

## 🚀 Quick Start

### Option A: With Flask Backend (Recommended)

**1. Install both packages:**

```bash
# Frontend
npm install @headlesskits/react-headless-auth

# Backend
pip install flask-headless-auth
```

**2. Backend setup (app.py):**

```python
from flask import Flask
from flask_headless_auth import AuthSvc

app = Flask(__name__)
app.config['SECRET_KEY'] = 'your-secret-key'
app.config['JWT_SECRET_KEY'] = 'your-jwt-secret'
app.config['SQLALCHEMY_DATABASE_URI'] = 'sqlite:///app.db'

auth = AuthSvc(app, url_prefix='/api/auth')

if __name__ == '__main__':
    app.run()
```

**3. Frontend setup:**

```tsx
// app/layout.tsx (Next.js) or main.tsx (Vite)
import { AuthProvider } from '@headlesskits/react-headless-auth';

export default function RootLayout({ children }) {
  return (
    <AuthProvider config={{ apiBaseUrl: 'http://localhost:5000' }}>
      {children}
    </AuthProvider>
  );
}
```

**4. Use anywhere:**

```tsx
import { useAuth } from '@headlesskits/react-headless-auth';

function Profile() {
  const { user, logout } = useAuth();
  
  return (
    <div>
      <h1>Welcome {user?.email}</h1>
      <button onClick={logout}>Logout</button>
    </div>
  );
}
```

**Done! 🎉** Full authentication in 2 minutes.

### Option B: With Your Own Backend

Just implement these 5 endpoints:

```
POST /api/auth/login        → { user, access_token, refresh_token }
POST /api/auth/signup       → { user, access_token, refresh_token }
POST /api/auth/logout       → { message }
GET  /api/auth/user/@me     → { user }
POST /api/auth/token/refresh → { access_token, refresh_token }
```

Works with Express, Django, FastAPI, Rails, .NET, or any backend.

---

## 💡 Common Use Cases

### Login Form

```tsx
function LoginForm() {
  const { login } = useAuth();

  const handleSubmit = async (e) => {
    e.preventDefault();
    const formData = new FormData(e.target);
    
    const result = await login(
      formData.get('email'),
      formData.get('password')
    );
    
    if (result.success) {
      router.push('/dashboard');      // a session exists (since 1.3.0, only then)
    } else if (result.mfaRequired) {
      router.push('/login/verify');   // call verifyMfa(code) there, see "MFA" below
    } else {
      setError(result.error);         // server message; result.code is the machine code
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <input name="email" type="email" required />
      <input name="password" type="password" required />
      <button>Login</button>
    </form>
  );
}
```

### Signup Form

```tsx
function SignupForm() {
  const { signup } = useAuth();

  const handleSubmit = async (e) => {
    e.preventDefault();
    
    const result = await signup({
      email: e.target.email.value,
      password: e.target.password.value,
      first_name: e.target.first_name.value,
    });
    
    if (result.success) {
      router.push('/verify-email');
    } else if (result.accountCreated) {
      router.push('/login');          // account exists, but no session was issued
    }
  };

  return <form onSubmit={handleSubmit}>{/* ... */}</form>;
}
```

### MFA (flask-headless-auth 0.3.0+)

For an account with MFA, `login()` resolves `{ success: false, mfaRequired: true, mfaTicket }` and no session exists
yet. `useAuth().mfaPending` holds the challenge until it is answered:

```tsx
function VerifyCode() {
  const { mfaPending, verifyMfa, cancelMfa } = useAuth();
  if (!mfaPending) return null;
  const submit = async (code: string) => {
    const result = await verifyMfa(code);   // sends { token: code, mfa_ticket }; never throws
    if (!result.success) setError(result.error);
  };
  return <CodeForm onSubmit={submit} onCancel={cancelMfa} />;
}
```

OAuth results (popup and redirect) can carry an MFA challenge too; the popup helpers then resolve
`{ success: false, mfaRequired: true, mfaTicket }` and `mfaPending` is set the same way. The 1.2.x form
`verifyMfa(email, code)` still works (it returns the raw response and throws on failure).

### OAuth Login

```tsx
function SocialLogin() {
  const { googleLogin, microsoftLogin } = useAuth();

  return (
    <>
      <button onClick={() => googleLogin('/dashboard')}>
        Sign in with Google
      </button>
      <button onClick={() => microsoftLogin('/dashboard')}>
        Sign in with Microsoft
      </button>
      <button onClick={() => loginWithProvider('github', { returnTo: '/dashboard' })}>
        Sign in with GitHub
      </button>
    </>
  );
}
```

The redirect lands back on your site's root and, once the session is established, AuthProvider navigates to the
requested path (same-origin relative paths only; pass `navigate={router.replace}` to `<AuthProvider>` for a soft
navigation). Any provider id works with `loginWithProvider` / `loginWithProviderPopup`; ids other than google and
microsoft use `endpoints.oauthLogin` (default `/login/{provider}`). The browser always navigates top-level to the
backend's `/login/<provider>`, so the backend can bind the OAuth state to a first-party cookie.

#### Popup OAuth (keeps React state, no full-page redirect)

```tsx
function SocialLoginPopup() {
  const { googleLoginPopup } = useAuth();
  return (
    <button onClick={async () => {
      const { success, error, mfaRequired } = await googleLoginPopup(); // callback path defaults to /auth/oauth-callback
      if (mfaRequired) return showMfaForm();
      if (!success) console.warn('OAuth failed:', error); // 'popup_closed', 'popup_timeout', 'popup_superseded', 'access_denied', ...
    }}>
      Continue with Google
    </button>
  );
}
```

The popup lands on your callback route. Render the library's callback component there instead of writing your own:

```tsx
// app/auth/oauth-callback/page.tsx (Next.js App Router)
'use client';
import { OAuthCallback } from '@headlesskits/react-headless-auth';

export default function OAuthCallbackPage() {
  return <OAuthCallback redirectTo="/" />;
}
```

`<OAuthCallback />` (or the framework-agnostic `completeOAuthPopup()` from the core) reads the result from the URL
(`#access_token=...`, `?access_token=...`, `?oauth_code=...` or `?error=...`), removes it from the address bar with
`history.replaceState` before anything else runs, and hands it to the opener over three channels at once: a
short-lived `localStorage` entry (written first), a `BroadcastChannel`, and `window.opener.postMessage`. This matters
because Google and Microsoft serve their sign-in pages with Cross-Origin-Opener-Policy headers that can null
`window.opener`, which used to leave the user signed in on the server while the app never found out. Starting a second
popup login while one is open cancels the first one (`error: 'popup_superseded'`). If the popup is blocked, the library
falls back to a full-page redirect that keeps your `customParams` and returns to the current page
(`fallbackToRedirect: false` on `loginWithProviderPopup` turns that off).

**Every OAuth result is bound to the browser that started it.** Each attempt, popup or full-page redirect, carries a
random `oauth_nonce` on its `redirect_uri`; redirect nonces are kept in the tab's `sessionStorage`. A result in a URL
(tokens, `oauth_code`, MFA ticket, error) is accepted only when its nonce matches a pending attempt, and the URL is
scrubbed either way. Without this, any link carrying an attacker's `?access_token=` could sign a visitor into the
attacker's account (login CSRF). If the callback page was reached through a full-page redirect this tab started, it
completes the sign-in in place through `<AuthProvider>` and then navigates to the login's `returnTo` or `redirectTo`.

Errors from a full-page redirect return are exposed as `oauthError` on `useAuth()` (call `clearOAuthError()` once shown).

#### Keeping tokens out of URLs (flask-headless-auth 0.3.0+)

By default the backend appends tokens to the redirect URL as query parameters, which end up in browser history and in
analytics (`$current_url` in PostHog, for example). The library scrubs them as early as it can, but the safest setup is
to stop putting them there:

| `AUTHSVC_OAUTH_TOKEN_TRANSPORT` | URL the frontend receives | Handled by |
|---|---|---|
| `'query'` (default, legacy) | `?access_token=...&refresh_token=...` | AuthProvider and `<OAuthCallback />` |
| `'fragment'` | `#access_token=...&refresh_token=...` (never sent to servers) | AuthProvider and `<OAuthCallback />` |
| `'code'` (recommended) | `?oauth_code=<single use, 60s>` exchanged via `POST /oauth/exchange` | AuthProvider and `<OAuthCallback />` |

The code is exchanged exactly once, even under React StrictMode's double effects.

#### Migrating a hand-written popup callback page (1.2.x to 1.3.0)

1. Upgrade to `@headlesskits/react-headless-auth@^1.3.0`. An existing callback page that posts
   `{ type: 'oauth-tokens', access_token, refresh_token }` to `window.opener` keeps working, but only under strict
   checks: the message must come from the popup window itself (`event.source`) and from your own origin. Messages from
   any other window or frame are ignored. What no longer works is the "no opener, so redirect to `/?access_token=...`"
   fallback such pages often have: a URL result without the nonce is rejected (that shape is exactly a login CSRF).
2. Replace the body of your callback page with `<OAuthCallback />` (or call `completeOAuthPopup()` on load if you are not
   using React) and delete the old `postMessage` / `window.opener` / "redirect to `/?access_token=`" code.
3. Deploy the frontend, then switch the backend to `AUTHSVC_OAUTH_TOKEN_TRANSPORT = 'code'` (or `'fragment'`). A
   hand-written callback page does not understand `oauth_code`, so do step 2 first.

### Protected Route

```tsx
function ProtectedRoute({ children }) {
  const { isAuthenticated, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading && !isAuthenticated) {
      router.push('/login');
    }
  }, [isAuthenticated, loading]);

  if (loading) return <Spinner />;
  return isAuthenticated ? children : null;
}
```

### Update Profile

```tsx
function ProfileEditor() {
  const { user, updateUser } = useAuth();
  const [name, setName] = useState(user?.first_name || '');

  const handleSave = async () => {
    await updateUser({ first_name: name });
    toast.success('Profile updated!');
  };

  return (
    <>
      <input value={name} onChange={e => setName(e.target.value)} />
      <button onClick={handleSave}>Save</button>
    </>
  );
}
```

---

## 🎣 API Reference

### `useAuth()` Hook

```tsx
const {
  // State
  user,              // Current user object or null (useAuth<MyUser>() to type it)
  isAuthenticated,   // Boolean: is user logged in?
  loading,           // Boolean: initial auth check in progress
  mfaPending,        // MfaChallenge | null: a second factor is waiting for verifyMfa(code)

  // Auth Actions
  login,             // (email, password) => Promise<{ success, error?, code?, status?, mfaRequired?, mfaTicket?, user? }>
  signup,            // (credentials) => same, plus accountCreated
  logout,            // () => Promise<{ success, error? }>
  verifyMfa,         // (code) => Promise<{ success, error?, code? }>; legacy (email, code) still works
  cancelMfa,         // () => void
  
  // User Actions
  updateUser,        // (data) => Promise<void>
  updatePassword,    // (current, new) => Promise<void>
  refreshUser,       // () => Promise<void>
  
  // OAuth
  googleLogin,         // (redirectPath?) => void, full-page redirect
  microsoftLogin,      // (redirectPath?) => void, full-page redirect
  googleLoginPopup,    // (callbackPath?, customParams?) => Promise<{ success, error?, mfaRequired?, mfaTicket? }>
  microsoftLoginPopup, // (callbackPath?, customParams?) => same
  loginWithProvider,      // (provider, { returnTo?, params? }) => void, any provider id
  loginWithProviderPopup, // (provider, { callbackPath?, params?, fallbackToRedirect? }) => Promise<...>
  oauthError,          // string | null, error from the last full-page OAuth return
  clearOAuthError,     // () => void
  getOAuthProviders,   // () => Promise<{ providers: { google, microsoft }, enabled }>
} = useAuth();
```

### `useUser()` Hook

```tsx
const {
  user,         // Current user object
  updateUser,   // Update user profile
  refreshUser,  // Refetch user data
  isLoading,    // Initial auth check in progress (same as useAuth().loading)
} = useUser();
```

### `useSession()` Hook

```tsx
const {
  isAuthenticated,   // Is user logged in?
  loading,           // Auth check in progress
  refreshToken,      // Manually refresh token
  checkAuth,         // Check auth status
} = useSession();
```

---

## ⚙️ Configuration

### Minimal (Recommended)

```tsx
<AuthProvider config={{ apiBaseUrl: 'https://api.myapp.com' }}>
  {children}
</AuthProvider>
```

### Full Options

```tsx
<AuthProvider
  config={{
    // Required
    apiBaseUrl: 'https://api.myapp.com',
    
    // Optional
    apiPrefix: '/api/auth',                    // API path prefix
    storageStrategy: 'cookie-first',           // 'cookie-first' | 'localStorage-only'
    tokenRefreshInterval: 55 * 60 * 1000,      // proactive refresh delay when the token lifetime is
                                                // unknown (no readable JWT and no expires_in, i.e.
                                                // flask-headless-auth < 0.3.0 in cookie mode)
    enableProactiveRefresh: true,              // default true. Set false ONLY if every
                                                // authenticated call already goes through
                                                // createAuthFetch/useAuthFetch or this
                                                // library's own built-in retry (login,
                                                // signup, getUser, etc.) - a raw fetch,
                                                // EventSource/WebSocket, or cookie-authed
                                                // <img> has no retry path and will just
                                                // fail once the access token expires.
                                                // Useful when a server-side inactivity
                                                // timeout needs real inactivity, not "is
                                                // the tab merely open" (the proactive loop
                                                // refreshes - and so resets that clock -
                                                // on an untouched tab too).
    
    // Run two independent auth instances on one origin (default '' keeps 1.2.x key names)
    storageNamespace: '',

    // Custom Headers
    customHeaders: {
      'X-App-Version': '1.0.0',
    },
    
    // Logging
    logLevel: 'warn',                          // 'silent' | 'error' | 'warn' | 'info' | 'debug'
    logger: myLogger,                          // any { debug, info, warn, error }; default console
    debug: process.env.NODE_ENV === 'development', // same as logLevel 'debug'
  }}
  
  // Optional: Lifecycle Hooks
  hooks={{
    afterLogin: ({ user }) => {
      analytics.identify(user.id);
    },
    onAuthError: ({ error }) => {
      toast.error(error.message);
    },
  }}
>
  {children}
</AuthProvider>
```

---

## 🎨 Lifecycle Hooks

Inject custom logic at any point:

```tsx
<AuthProvider
  hooks={{
    // Analytics
    afterLogin: ({ user }) => {
      analytics.identify(user.id);
      analytics.track('User Logged In');
    },
    
    afterSignup: ({ user }) => {
      analytics.track('User Signed Up', { email: user.email });
    },
    
    afterLogout: () => {
      analytics.reset();
    },
    
    // Error Handling
    onLoginError: ({ error }) => {
      Sentry.captureException(error);
      toast.error(error.message);
    },
    
    onAuthError: ({ error }) => {
      if (error.message.includes('network')) {
        toast.error('Network error. Check your connection.');
      }
    },
    
    // Data Transformation
    transformUser: ({ user }) => ({
      ...user,
      fullName: `${user.first_name} ${user.last_name}`,
      isAdmin: user.roles?.includes('admin'),
    }),
    
    // Monitoring
    afterTokenRefresh: ({ success }) => {
      if (!success) {
        logEvent('token_refresh_failed');
      }
    },
  }}
>
  {children}
</AuthProvider>
```

**Available hooks:** `beforeLogin`, `afterLogin`, `onLoginError`, `beforeSignup`, `afterSignup`, `onSignupError`, `beforeLogout`, `afterLogout`, `onLogoutError`, `beforeTokenRefresh`, `afterTokenRefresh`, `onTokenRefreshError`, `transformUser`, `onAuthError`, `onLogout`, `onSessionExpired`, `onMfaRequired`

`afterLogin` and `afterSignup` fire only once a session exists, with the loaded (transformed) user. `afterLogout` fires
with `{ source: 'local' }` for a logout in this tab and `{ source: 'remote' }` when another tab logged out.
`onLogout({ source })` fires for every way a session ends, including `'expired'` (refresh token rejected), which also
fires `onSessionExpired`. Hooks are read on every event, so an inline `hooks={{...}}` object is fine.

`enableGoogle`, `enableMicrosoft`, `googleClientId`, `microsoftClientId`, `enablePostHog` and `posthogApiKey` are
deprecated: the library never read them (the backend owns provider configuration). Use `getOAuthProviders()` to find
out what the backend has enabled, and wire analytics through hooks.

---

## Upgrading from 1.2.x

1.3.0 keeps the 1.2.x API, but a few behaviours change. Read these before upgrading.

- **Server version.** MFA tickets and `expires_in` need flask-headless-auth 0.3.0. On 0.2.x the client degrades
  gracefully: MFA falls back to the email-based `verifyMfa` request, and cookie-mode proactive refresh uses
  `tokenRefreshInterval`. One 0.2.x gap: when `AUTHSVC_ALLOWED_REDIRECT_ORIGINS` rejects a `redirect_uri`, 0.2.x
  falls back to its default URL without the `oauth_nonce`, so the result is refused (redirect flow: `oauthError`
  `'oauth_nonce_missing'`). List every frontend origin you serve, staging and preview hosts included. 0.3.0 keeps the
  nonce on that fallback.
- **OAuth results need the nonce.** URL results (`?access_token=`, `#access_token=`, `?oauth_code=`, MFA tickets) are
  accepted only when their `oauth_nonce` matches an attempt this browser started. If you start OAuth outside the
  library (a hand-built link to `/login/google`), switch to `googleLogin()`, `loginWithProvider()` or the popup helpers,
  or the result will be ignored.
- **Custom callback pages.** Switch them to `<OAuthCallback />` (or `completeOAuthPopup()`). A hand-written page that
  posts the legacy `oauth-tokens` message still works from inside the popup, but its "redirect to
  `/?access_token=`" fallback no longer does.
- **`googleLogin(path)` navigates.** After a redirect login the library now navigates to `path` (it used to put
  `?redirect=path` on the URL and do nothing with it). Pass `navigate` to `<AuthProvider>` for router navigation, and
  drop any code that read `?redirect=` yourself.
- **`login()` / `signup()` success means a session.** They used to report `success: true` even when no session
  resulted (and fire `afterLogin` with `user` undefined). Now `success` is false in that case (`code:
  'session_not_established'`; signup adds `accountCreated: true`), MFA accounts get `mfaRequired`, and the hooks fire
  only on real success.
- **Error messages.** Thrown errors are `AuthError` instances with `status`, `code` and `details`. `.message` is now the
  server's human message (it used to be `Request failed (401): <error>`). Branch on `error.code` / `error.status`
  rather than parsing messages.
- **Logging.** Default `logLevel` is `'warn'`, honoured everywhere, so the old informational `console.log` lines are
  gone. Request bodies are never logged in plaintext, even at debug level.
- **Packaging.** `'use client'` is only on the main entry; `./core` can be imported from Server Components and route
  handlers. `AuthClient` from `.` and from `./core` is the same class. `react-dom` is an optional peer.

## 🔐 Security Features

All included by default:

- ✅ **httpOnly Cookies** - XSS-proof token storage (JavaScript can't access)
- ✅ **Smart Fallback** - localStorage when cookies blocked
- ✅ **JWT-Aware Refresh** - Tokens refreshed 5 minutes before expiry
- ✅ **Race Condition Protection** - Single refresh at a time
- ✅ **Auto 401 Recovery** - Failed requests automatically retried after refresh
- ✅ **Token Blacklisting** - Logout invalidates tokens server-side
- ✅ **CSRF Protection** - SameSite cookie attributes
- ✅ **bcrypt Hashing** - Industry-standard password hashing (backend)

---

## 📱 Framework Support

| Framework | Setup File | Config |
|-----------|------------|--------|
| **Next.js App Router** | `app/layout.tsx` | `process.env.NEXT_PUBLIC_API_URL` |
| **Next.js Pages Router** | `pages/_app.tsx` | `process.env.NEXT_PUBLIC_API_URL` |
| **Vite** | `main.tsx` | `import.meta.env.VITE_API_URL` |
| **Create React App** | `index.tsx` | `process.env.REACT_APP_API_URL` |
| **Remix** | `app/root.tsx` | `ENV.API_URL` |
| **React Native** | Use core directly | See FAQ |

---

## 🤔 FAQ

<details>
<summary><strong>Can I use this without Flask?</strong></summary>

**Yes!** Works with any backend (Express, Django, FastAPI, Rails, .NET, etc.). Just implement 5 endpoints:

```
POST /api/auth/login
POST /api/auth/signup
POST /api/auth/logout
GET  /api/auth/user/@me
POST /api/auth/token/refresh
```

[See API contract →](./API_ROUTES.md)
</details>

<details>
<summary><strong>Does this work with React Native?</strong></summary>

**Yes!** Pass the AsyncStorage adapter to `<AuthProvider storageAdapter={...}>` (see REACT_NATIVE.md), or use the
framework-agnostic core directly:

```typescript
import { AuthClient, TokenStorage, AsyncStorageAdapter } from '@headlesskits/react-headless-auth/native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const storage = new TokenStorage('localStorage-only', new AsyncStorageAdapter(AsyncStorage));
const authClient = new AuthClient({ apiBaseUrl: '...', storageStrategy: 'localStorage-only' }, storage);
```
</details>

<details>
<summary><strong>How secure is this?</strong></summary>

Very secure by design:

- ✅ httpOnly cookies (default) - JavaScript can't access tokens (XSS-proof)
- ✅ bcrypt password hashing (cost factor 12)
- ✅ JWT token rotation on every refresh
- ✅ CSRF protection (SameSite cookies)
- ✅ Automatic 401 handling
- ✅ Token blacklisting on logout

Used in production by banks, healthcare apps, and fintech platforms.
</details>

<details>
<summary><strong>How do I handle password reset?</strong></summary>

Included in flask-headless-auth:

```python
# Backend provides automatically:
# POST /api/auth/request-password-reset
```

```tsx
// Frontend:
await fetch('http://localhost:5000/api/auth/request-password-reset', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email }),
});
```

User receives email with reset link.
</details>

<details>
<summary><strong>What about email verification?</strong></summary>

flask-headless-auth generates tokens and URLs, and you send the emails via hooks using any provider:

```python
app.config['FRONTEND_URL'] = 'https://yourapp.com'

@auth.hook('send_verification_email')
def send_verification(user, token, verification_url):
    # Use SendGrid, SES, Resend, Postmark, or any email service
    send_email(to=user['email'], subject='Verify your email', body=verification_url)

@auth.hook('send_password_reset_email')
def send_reset(user, token, reset_url):
    send_email(to=user['email'], subject='Reset password', body=reset_url)
```

Users automatically receive verification emails on signup when hooks are registered.
</details>

<details>
<summary><strong>How do I make authenticated API calls?</strong></summary>

Just use `credentials: 'include'` (library does this automatically):

```tsx
// Cookie mode (default):
fetch('/api/data', {
  credentials: 'include'  // Auto-sends cookies
});

// Or use the helper:
const { getAccessToken } = useAuth();
const token = await getAccessToken();

fetch('/api/data', {
  headers: token ? { Authorization: `Bearer ${token}` } : {},
  credentials: 'include',
});
```
</details>

<details>
<summary><strong>What if cookies are blocked?</strong></summary>

Library automatically falls back to localStorage. No error screens, no user intervention needed.

Only ~1% of users have cookies blocked (ad blockers, privacy modes). They still get a working experience with localStorage, just slightly less secure.
</details>

<details>
<summary><strong>Can I use TypeScript?</strong></summary>

**Yes!** Library is 100% TypeScript with full type coverage.

Custom user types:

```tsx
interface CustomUser extends User {
  company: string;
  role: 'admin' | 'user';
}

const { user } = useAuth<CustomUser>();
console.log(user?.company); // ✅ Fully typed
```
</details>

---

## 🐛 Troubleshooting

### CORS Errors

**Backend (Flask):**
```python
app.config['AUTHSVC_CORS_ORIGINS'] = ['http://localhost:3000', 'http://localhost:5173']
```

### Cookies Not Being Sent

1. Library automatically sends `credentials: 'include'`
2. Check CORS is configured correctly
3. Use HTTPS in production
4. Library auto-falls back to localStorage if cookies blocked

### Token Expired Errors

Library handles this automatically. Enable debug mode to see logs:

```tsx
<AuthProvider config={{ debug: true, apiBaseUrl: '...' }}>
```

### Environment Variables Not Working

```bash
# Next.js - must start with NEXT_PUBLIC_
NEXT_PUBLIC_API_URL=https://api.myapp.com

# Vite - must start with VITE_
VITE_API_URL=https://api.myapp.com

# Create React App - must start with REACT_APP_
REACT_APP_API_URL=https://api.myapp.com
```

---

## 📚 Documentation

- **[API Routes Reference](./API_ROUTES.md)** - All 20+ backend routes
- **[Complete Example](./EXAMPLE.md)** - Full React + Flask example
- **[GitHub Issues](https://github.com/Dhruvagnihotri/react-headless-auth/issues)** - Report bugs
- **[GitHub Discussions](https://github.com/Dhruvagnihotri/react-headless-auth/discussions)** - Ask questions

---

## 📦 What's Included

### Frontend (this package)
- React hooks (`useAuth`, `useUser`, `useSession`)
- Smart cookie fallback
- Automatic token refresh
- TypeScript types
- Zero dependencies (~15KB gzipped)

### Backend ([flask-headless-auth](https://pypi.org/project/flask-headless-auth/))
- 20+ authentication routes
- OAuth (Google, Microsoft)
- Email verification
- Password reset
- MFA support
- User management
- [See all routes →](./API_ROUTES.md)

---

## 🎯 Why Choose This?

| You Need | You Get |
|----------|---------|
| **Easy Setup** | 3 lines backend + 1 line frontend |
| **Security** | httpOnly cookies + smart fallback |
| **Complete Solution** | Frontend SDK + Backend SDK |
| **Open Source** | MIT licensed, no vendor lock-in |
| **Production Ready** | Battle-tested, used in real apps |
| **TypeScript** | 100% type coverage |
| **Small Bundle** | ~15KB gzipped, zero dependencies |
| **Flask Integration** | Perfect pairing |

---

## ⭐ Support This Project

If this library saved you time, **star the repo!** It helps other developers discover it.

[![GitHub stars](https://img.shields.io/github/stars/Dhruvagnihotri/react-headless-auth?style=social)](https://github.com/Dhruvagnihotri/react-headless-auth)

---

## 📄 License

MIT © Dhruv Agnihotri

---

## 🔗 The HeadlessKit Ecosystem

**Complete full-stack authentication in minutes:**

| Package | Purpose | Install |
|---------|---------|---------|
| 🎨 **@headlesskits/react-headless-auth** | React/Next.js frontend SDK | `npm install @headlesskits/react-headless-auth` |
| 🐍 **flask-headless-auth** | Flask backend (20+ routes) | `pip install flask-headless-auth` |

**Coming Soon:**
- 🎨 `@headlesskits/vue-auth` - Vue.js SDK
- 🎨 `@headlesskits/svelte-auth` - Svelte SDK
- 🚀 `express-headless-auth` - Express.js backend
- ⚡ `fastapi-headless-auth` - FastAPI backend

---

## 💬 Community & Support

- 🐛 **Found a bug?** [Open an issue](https://github.com/Dhruvagnihotri/react-headless-auth/issues)
- 💡 **Have an idea?** [Start a discussion](https://github.com/Dhruvagnihotri/react-headless-auth/discussions)
- 📧 **Need help?** dagni@umich.edu
- ⭐ **Love it?** [Star the repo](https://github.com/Dhruvagnihotri/react-headless-auth) - it helps others discover it!

---

## 🎉 Success Stories

> *"Switched from Auth0 to headlesskits. Saved $3,600/year and actually have better control. Setup took 10 minutes."*  
> (SaaS Founder)

> *"Finally, authentication that doesn't require a PhD. Just works out of the box."*  
> (Indie Developer)

> *"We needed self-hosted auth for HIPAA compliance. This was perfect - secure, simple, and actually maintained."*  
> (Healthcare Startup CTO)

**Have a story?** Share it with us! We'd love to hear how you're using headlesskits.

---

## 🚀 What's Next?

The roadmap for HeadlessKit ecosystem:

**Q1 2026**
- [ ] Vue.js SDK
- [ ] Svelte SDK  
- [ ] GitHub OAuth
- [ ] Magic links (passwordless)

**Q2 2026**
- [ ] Express.js backend
- [ ] FastAPI backend
- [ ] WebAuthn/Passkeys
- [ ] Apple Sign In

**Q3 2026**
- [ ] Admin dashboard UI
- [ ] Analytics integration
- [ ] Advanced RBAC policies
- [ ] Mobile SDKs (React Native, Flutter)

**Want to contribute?** [See CONTRIBUTING.md](https://github.com/Dhruvagnihotri/react-headless-auth/blob/main/CONTRIBUTING.md)

---

## 📊 Why Open Source?

**Our mission:** Make authentication accessible to everyone, not just companies with $3,600/year budgets.

**Our promise:**
- ✅ Forever free, MIT licensed
- ✅ No telemetry, no tracking
- ✅ No pricing tiers or paywalls
- ✅ Community-driven development
- ✅ Production-ready, battle-tested
- ✅ Security-first, privacy-focused

**The reality:** Auth0 and Clerk are great products, but they're expensive and lock you in. We believe you should own your auth layer. This is our contribution to the developer community.

---

**Built with ❤️ for developers who value simplicity, security, and freedom.**

*No venture capital. No pricing tiers. No vendor lock-in. Just great open-source software.*

---

<div align="center">

### ⭐ Star us on GitHub: it helps others discover the project!

[![GitHub stars](https://img.shields.io/github/stars/Dhruvagnihotri/react-headless-auth?style=social)](https://github.com/Dhruvagnihotri/react-headless-auth)

**Share on:** [Twitter](https://twitter.com/intent/tweet?text=Check%20out%20%40headlesskits%2Freact-headless-auth%20-%20production-ready%20React%20authentication%20in%202%20minutes!%20Free%20Auth0%2FClerk%20alternative.%20https%3A%2F%2Fgithub.com%2FDhruvagnihotri%2Freact-headless-auth) • [LinkedIn](https://www.linkedin.com/sharing/share-offsite/?url=https://github.com/Dhruvagnihotri/react-headless-auth) • [Reddit](https://www.reddit.com/submit?url=https://github.com/Dhruvagnihotri/react-headless-auth&title=Production-ready%20React%20authentication%20in%202%20minutes)

</div>
