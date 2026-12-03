export function serializeError(error: unknown) {
  if (!(error instanceof Error)) return { message: String(error) };

  const fields: { message: string; code?: string | number; detail?: string; stack?: string } = {
    message: error.message,
  };
  if ('code' in error && (typeof error.code === 'string' || typeof error.code === 'number')) {
    fields.code = error.code;
  }
  if ('detail' in error && typeof error.detail === 'string') fields.detail = error.detail;
  if (error.stack) fields.stack = error.stack;
  return fields;
}

export function publicDatabaseFailure(error: unknown) {
  if (typeof error !== 'object' || error === null) return null;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
  const message = 'message' in error && typeof error.message === 'string' ? error.message : '';

  if (code === '42P01') {
    return { status: 503, error: 'The service database schema is not ready. Retry after migrations complete.' };
  }
  if (
    code === 'ECIRCUITBREAKER'
    || code.startsWith('08')
    || ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', '53300', '57P01', '57P02', '57P03'].includes(code)
    || /circuit breaker/i.test(message)
  ) {
    return { status: 503, error: 'The database is temporarily unavailable. Please try again shortly.' };
  }
  return null;
}
