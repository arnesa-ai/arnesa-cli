/** A failure with a stable code and exit code; lives apart from `http.ts` so a local-only command can throw it. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly exitCode: number,
    readonly code: string,
    readonly details: unknown = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
