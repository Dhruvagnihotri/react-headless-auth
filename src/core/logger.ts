/**
 * Level-filtered logging. Every message the library emits goes through
 * here, so `logLevel` (default 'warn') and a custom `logger` are honoured
 * everywhere instead of the old mix of unconditional console.log calls.
 */

export type LogLevel = 'silent' | 'error' | 'warn' | 'info' | 'debug';

/** Any subset of console's methods. Missing methods are skipped. */
export interface AuthLogger {
  debug?: (...args: unknown[]) => void;
  info?: (...args: unknown[]) => void;
  warn?: (...args: unknown[]) => void;
  error?: (...args: unknown[]) => void;
}

export interface ResolvedLogger {
  debug: (...args: unknown[]) => void;
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
  /** True if messages at `level` are emitted. */
  enabled: (level: Exclude<LogLevel, 'silent'>) => boolean;
}

const RANK: Record<LogLevel, number> = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 };

export interface LoggerOptions {
  logger?: AuthLogger | null;
  logLevel?: LogLevel;
  /** Legacy flag: `debug: true` means logLevel 'debug'. */
  debug?: boolean;
}

export function createLogger(options: LoggerOptions = {}): ResolvedLogger {
  const level: LogLevel = options.debug ? 'debug' : options.logLevel ?? 'warn';
  const sink: AuthLogger = options.logger ?? (typeof console !== 'undefined' ? console : {});
  const threshold = RANK[level] ?? RANK.warn;
  const enabled = (l: Exclude<LogLevel, 'silent'>) => RANK[l] <= threshold;
  const make = (l: Exclude<LogLevel, 'silent'>) => (...args: unknown[]) => {
    if (!enabled(l)) return;
    const fn = sink[l] ?? (l === 'debug' ? (sink as any).log : undefined);
    if (typeof fn !== 'function') return;
    try {
      fn.apply(sink, args);
    } catch {
      // A broken logger must never break auth.
    }
  };
  return { debug: make('debug'), info: make('info'), warn: make('warn'), error: make('error'), enabled };
}

const SENSITIVE_KEYS = new Set([
  'password',
  'current_password',
  'new_password',
  'confirm_password',
  'token',
  'access_token',
  'refresh_token',
  'mfa_token',
  'mfa_ticket',
  'code',
  'oauth_code',
]);

/** Copy of a request body (JSON string or object) with credential fields replaced, for debug logs. */
export function redactBody(body: unknown): unknown {
  if (body === undefined || body === null) return body;
  let value: unknown = body;
  if (typeof body === 'string') {
    try {
      value = JSON.parse(body);
    } catch {
      return '[unparsed body]';
    }
  } else if (typeof body !== 'object' || Object.getPrototypeOf(body) !== Object.prototype) {
    // FormData, Blob, streams: never dump them.
    return '[body]';
  }
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEYS.has(key.toLowerCase()) ? '[redacted]' : v;
  }
  return out;
}
