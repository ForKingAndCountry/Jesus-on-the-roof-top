/**
 * The one error type services throw. Route handlers wrapped in withErrorHandling()
 * turn it into { "error": { code, message, details? } } with the right HTTP status.
 */
export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const isAppError = (error: unknown): error is AppError => error instanceof AppError;

/** 400: input failed validation. */
export const validation = (message = 'The request is not valid.', details?: unknown) =>
  new AppError('VALIDATION_ERROR', message, 400, details);

/** 400: request body is not parseable JSON. */
export const invalidJson = () =>
  new AppError('INVALID_JSON', 'The request body must be valid JSON.', 400);

/** 401: not signed in. */
export const unauthorized = (message = 'You need to sign in.') =>
  new AppError('UNAUTHORIZED', message, 401);

/** 403: signed in but not allowed. */
export const forbidden = (message = 'You do not have permission to do this.') =>
  new AppError('FORBIDDEN', message, 403);

/** 404: the thing does not exist (or must not be revealed). */
export const notFound = (what = 'Resource') => new AppError('NOT_FOUND', `${what} not found.`, 404);

/** 409: clashes with existing state (duplicate slug, overlapping live window...). */
export const conflict = (code: string, message: string, details?: unknown) =>
  new AppError(code, message, 409, details);

/** 422: well-formed request that breaks a business rule. */
export const businessRule = (code: string, message: string, details?: unknown) =>
  new AppError(code, message, 422, details);

/** 429: rate limited. */
export const tooManyRequests = (message = 'Too many requests. Please slow down.') =>
  new AppError('RATE_LIMITED', message, 429);
