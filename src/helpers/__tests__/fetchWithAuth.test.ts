import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createAuthFetch } from '../fetchWithAuth';

const ok = () => new Response('{}', { status: 200 });
const unauthorized = () => new Response('{}', { status: 401 });

describe('createAuthFetch', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    globalThis.fetch = fetchMock as any;
  });

  it('refreshes once and retries after a 401', async () => {
    fetchMock.mockResolvedValueOnce(unauthorized()).mockResolvedValueOnce(ok());
    const refreshAccessToken = vi.fn(async () => true);
    const authFetch = createAuthFetch({ getAccessToken: async () => 't', refreshAccessToken });

    const res = await authFetch('/api/data', { method: 'POST', body: '{"a":1}' });
    expect(res.status).toBe(200);
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not refresh or retry when the caller already aborted', async () => {
    const controller = new AbortController();
    fetchMock.mockImplementationOnce(async () => {
      controller.abort();
      return unauthorized();
    });
    const refreshAccessToken = vi.fn(async () => true);
    const authFetch = createAuthFetch({ getAccessToken: async () => 't', refreshAccessToken });

    const res = await authFetch('/api/data', { signal: controller.signal });
    expect(res.status).toBe(401);
    expect(refreshAccessToken).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry if the caller aborts while the refresh is in flight', async () => {
    const controller = new AbortController();
    fetchMock.mockResolvedValueOnce(unauthorized());
    const refreshAccessToken = vi.fn(async () => { controller.abort(); return true; });
    const authFetch = createAuthFetch({ getAccessToken: async () => 't', refreshAccessToken });

    await authFetch('/api/data', { signal: controller.signal });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops after a failed refresh instead of looping on 401', async () => {
    fetchMock.mockResolvedValue(unauthorized());
    const refreshAccessToken = vi.fn(async () => false);
    const authFetch = createAuthFetch({ getAccessToken: async () => 't', refreshAccessToken, maxRetries: 5 });

    const res = await authFetch('/api/data');
    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
  });

  it('is bounded by maxRetries when the server keeps answering 401 after successful refreshes', async () => {
    fetchMock.mockResolvedValue(unauthorized());
    const authFetch = createAuthFetch({ getAccessToken: async () => 't', refreshAccessToken: async () => true, maxRetries: 2 });
    await authFetch('/api/data');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('sends a fresh clone of a Request each attempt (body readable on retry) and keeps its headers', async () => {
    const bodies: string[] = [];
    const seenHeaders: Array<string | null> = [];
    fetchMock.mockImplementation(async (input: Request, init: RequestInit) => {
      bodies.push(await input.text());
      seenHeaders.push(new Headers(init.headers).get('X-Custom'));
      return bodies.length === 1 ? unauthorized() : ok();
    });
    const authFetch = createAuthFetch({ getAccessToken: async () => 't', refreshAccessToken: async () => true });

    const request = new Request('https://api.example.com/data', {
      method: 'POST',
      body: 'payload',
      headers: { 'X-Custom': 'kept' },
    });
    const res = await authFetch(request);

    expect(res.status).toBe(200);
    expect(bodies).toEqual(['payload', 'payload']);
    expect(seenHeaders).toEqual(['kept', 'kept']);
  });

  it('never retries a one-shot stream body', async () => {
    fetchMock.mockResolvedValue(unauthorized());
    const refreshAccessToken = vi.fn(async () => true);
    const authFetch = createAuthFetch({ getAccessToken: async () => 't', refreshAccessToken });
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('x')); c.close(); } });

    await authFetch('/api/upload', { method: 'POST', body: stream, duplex: 'half' } as any);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refreshAccessToken).not.toHaveBeenCalled();
  });

  it('adds the bearer token in localStorage mode and defaults credentials to include', async () => {
    fetchMock.mockResolvedValue(ok());
    const authFetch = createAuthFetch({ getAccessToken: async () => 'tok' });
    await authFetch('/api/data', { headers: { 'X-A': '1' } });
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBe('Bearer tok');
    expect(headers.get('X-A')).toBe('1');
    expect(init.credentials).toBe('include');
  });
});
