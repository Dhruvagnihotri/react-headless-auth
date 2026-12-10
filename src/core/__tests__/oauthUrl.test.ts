import { describe, it, expect } from 'vitest';
import { parseOAuthCallbackUrl, stripOAuthParams } from '../oauthUrl';
import { generateOAuthNonce } from '../oauthChannel';

const BASE = 'https://app.example.com/auth/oauth-callback';

describe('parseOAuthCallbackUrl', () => {
  it('parses legacy query tokens', () => {
    expect(parseOAuthCallbackUrl(`${BASE}?access_token=a&refresh_token=r`)).toEqual({
      result: { kind: 'tokens', access_token: 'a', refresh_token: 'r' }, nonce: null, hasOAuthParams: true,
    });
  });

  it('parses fragment tokens, preferring them over the query', () => {
    expect(parseOAuthCallbackUrl(`${BASE}?oauth_nonce=n#access_token=ha&refresh_token=hr`).result)
      .toEqual({ kind: 'tokens', access_token: 'ha', refresh_token: 'hr' });
  });

  it('parses an exchange code and the nonce', () => {
    expect(parseOAuthCallbackUrl(`${BASE}?oauth_nonce=n&oauth_code=c`)).toEqual({
      result: { kind: 'code', code: 'c' }, nonce: 'n', hasOAuthParams: true,
    });
  });

  it('parses errors, including the backend double-? shape', () => {
    expect(parseOAuthCallbackUrl(`${BASE}?error=access_denied`).result).toEqual({ kind: 'error', error: 'access_denied' });
    const parsed = parseOAuthCallbackUrl(`${BASE}?oauth_nonce=n?error=token_generation_failed`);
    expect(parsed.nonce).toBe('n');
    expect(parsed.result).toEqual({ kind: 'error', error: 'token_generation_failed' });
  });

  it('treats a lone token as missing_tokens rather than half a session', () => {
    expect(parseOAuthCallbackUrl(`${BASE}?access_token=a`).result).toEqual({ kind: 'error', error: 'missing_tokens' });
  });

  it('ignores a plain anchor fragment and unrelated params', () => {
    expect(parseOAuthCallbackUrl('https://app.example.com/pricing?x=1#plans')).toEqual({
      result: { kind: 'none' }, nonce: null, hasOAuthParams: false,
    });
  });
});

describe('stripOAuthParams', () => {
  it('removes OAuth params from query and fragment and keeps the rest', () => {
    expect(stripOAuthParams(`${BASE}?redirect=%2Fdash&access_token=a&refresh_token=r&oauth_nonce=n`))
      .toBe(`${BASE}?redirect=%2Fdash`);
    expect(stripOAuthParams(`${BASE}#access_token=a&refresh_token=r`)).toBe(BASE);
    expect(stripOAuthParams(`${BASE}?oauth_code=c#section=2&access_token=a`)).toBe(`${BASE}#section=2`);
  });

  it('can leave error params alone', () => {
    expect(stripOAuthParams(`${BASE}?error=x&oauth_code=c`, { includeError: false })).toBe(`${BASE}?error=x`);
  });

  it('returns the input untouched when there is nothing to strip', () => {
    const href = 'https://app.example.com/page?a=1#anchor';
    expect(stripOAuthParams(href)).toBe(href);
  });
});

describe('generateOAuthNonce', () => {
  it('produces distinct URL-safe values', () => {
    const a = generateOAuthNonce();
    const b = generateOAuthNonce();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[a-z0-9]{16,}$/i);
  });

  it('falls back when crypto is unavailable', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    try {
      expect(generateOAuthNonce()).toMatch(/^[a-z0-9]{16,}$/i);
    } finally {
      if (original) Object.defineProperty(globalThis, 'crypto', original);
    }
  });
});
