/** The default API origin, injected at build time from `ARNESA_PUBLIC_API_URL` (D55: no domain in source). */
declare const __ARNESA_API_URL__: string | undefined;

/** Build-time default; empty when the bundle was made without `ARNESA_PUBLIC_API_URL`. Override with `--api` or `ARNESA_API_URL`. */
export const DEFAULT_API_URL = typeof __ARNESA_API_URL__ === 'string' ? __ARNESA_API_URL__ : '';
