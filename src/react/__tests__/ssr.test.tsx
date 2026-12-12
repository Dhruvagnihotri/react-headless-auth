// @vitest-environment node
/**
 * Server rendering (Next.js App Router, Remix): importing the package and
 * rendering AuthProvider, the hooks and <OAuthCallback /> must not touch
 * window, document, localStorage or BroadcastChannel, and must not fetch.
 */
import React from 'react';
import { renderToString } from 'react-dom/server';
import { describe, it, expect, vi } from 'vitest';
import * as pkg from '../../index';

describe('SSR safety', () => {
  it('renders the provider, useAuth and OAuthCallback on the server without browser globals', () => {
    expect(typeof (globalThis as any).window).toBe('undefined');
    const fetchSpy = vi.fn();
    const realFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as any;
    let seen: any;
    function Probe() {
      seen = pkg.useAuth();
      return <span>{seen.loading ? 'loading' : 'ready'}</span>;
    }
    try {
      const html = renderToString(
        <pkg.AuthProvider config={{ apiBaseUrl: 'https://api.example.com' }} hooks={{ afterLogin: () => {} }}>
          <Probe />
          <pkg.OAuthCallback />
        </pkg.AuthProvider>
      );
      expect(html).toContain('loading');
      expect(seen).toMatchObject({ isAuthenticated: false, loading: true, user: null });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
