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
