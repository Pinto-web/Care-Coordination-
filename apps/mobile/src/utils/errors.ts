/**
 * Extract a user-friendly error message from Axios / Express / Zod responses.
 * When the backend returns `{ error: 'Validation failed', details: { field: ['msg'] } }`,
 * formats the field-level validation messages instead of showing a generic "Validation failed".
 */
export function extractApiError(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  const data = (err as {
    response?: {
      data?: {
        error?: string;
        message?: string;
        details?: Record<string, string[] | undefined>;
      };
    };
  })?.response?.data;

  if (data?.details && typeof data.details === 'object') {
    const fieldMessages = Object.entries(data.details)
      .flatMap(([field, msgs]) =>
        (Array.isArray(msgs) ? msgs : [])
          .filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
          .map((m) => `${field}: ${m}`),
      );
    if (fieldMessages.length > 0) {
      return fieldMessages.join('\n');
    }
  }

  return data?.error || data?.message || fallback;
}
