/**
 * Typed error for failed auth API calls.
 *
 * flask-headless-auth error bodies carry up to three fields: `error` (the
 * legacy field, sometimes a machine code and sometimes human text), `code`
 * (snake_case machine code, 0.3.0+) and `message` (human text). Older
 * servers and other backends also use `msg` (flask-jwt-extended) and
 * `error_code`. AuthError normalises all of them so callers can branch on
 * `code` and show `message`.
 */

export interface AuthErrorOptions {
  status?: number;
  code?: string | null;
  details?: unknown;
}

/** Matches identifiers like `invalid_credentials`, `MFA_NOT_CONFIGURED`, `unauthorized`. */
const CODE_PATTERN = /^[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*$/;

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function looksLikeCode(value: string): boolean {
  return value.length <= 64 && CODE_PATTERN.test(value) && (value.includes('_') || value === value.toLowerCase());
}

export class AuthError extends Error {
  /** HTTP status of the failed response, or 0 when no response was received. */
  readonly status: number;
  /** snake_case machine code when the server sent one (`code`, `error_code`, or a code-like `error`). */
  readonly code: string | null;
  /** The parsed response body (or whatever else describes the failure). */
  readonly details: unknown;

  constructor(message: string, options: AuthErrorOptions = {}) {
    super(message);
    this.name = 'AuthError';
    this.status = options.status ?? 0;
    this.code = options.code ?? null;
    this.details = options.details;
    // Keep instanceof working when compiled down to ES5 by a consumer's toolchain.
    Object.setPrototypeOf(this, new.target.prototype);
  }

  /** Build an AuthError from a non-2xx response body (already parsed, or {} if it was not JSON). */
  static fromResponse(status: number, body: unknown): AuthError {
    const data = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const error = asString(data.error);
    const code =
      asString(data.code) ??
      asString(data.error_code) ??
      (error && looksLikeCode(error) ? error : null);
    const message =
      asString(data.message) ??
      asString(data.msg) ??
      error ??
      `Request failed (${status})`;
    return new AuthError(message, { status, code, details: body });
  }
}

export function isAuthError(error: unknown): error is AuthError {
  return error instanceof AuthError || (typeof error === 'object' && error !== null && (error as any).name === 'AuthError' && typeof (error as any).status === 'number');
}

/** True if `error` is an HTTP failure with one of `statuses` (falls back to message sniffing for foreign errors). */
export function hasStatus(error: unknown, ...statuses: number[]): boolean {
  if (isAuthError(error)) return statuses.includes(error.status);
  const message = (error as any)?.message;
  return typeof message === 'string' && statuses.some((s) => message.includes(String(s)));
}
