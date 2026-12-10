/* eslint-disable no-control-regex */
export const REDACTED = '[redacted]';

const TEXT_PATTERNS: readonly [RegExp, string][] = [
  [/([?&](?:token|code|state|csrfToken|access_token|id_token)=)[^&\s"']+/gi, `$1${REDACTED}`],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, `$1${REDACTED}`],
  // PEM private key headers (-----BEGIN ... PRIVATE KEY-----)
  [/-----BEGIN [A-Z ]{0,20}PRIVATE KEY-----/g, REDACTED],
  // Connection strings with a password, for any scheme (postgres, mysql, mongodb, redis, https ...).
  // Every part is bounded: an unbounded scheme or password is retried from each boundary of a hostile
  // `x://x://x://...`, `a.a.a.a...` or `sk-sk-sk-...` and takes quadratic time.
  // A password may contain `/`, `:` and `@` and runs to the last `@` before whitespace.
  // A port followed by `/` is not a password (so `https://host:443/@scope/pkg` is not a connection string).
  // Empty user is allowed (e.g., `redis://:password@host`).
  [
    /(\b[a-z][a-z0-9+.-]{0,31}:\/\/[^:\s/@]{0,256}:)(?!\d{1,5}\/)[^\s]{1,1024}@/gi,
    `$1${REDACTED}@`,
  ],
  // DSN style keys: Password=..., pwd=... (also matches DB_PASSWORD=, etc.)
  [/(?<![A-Za-z0-9])((?:password|passwd|pwd)\s*=\s*)[^;&\s"']+/gi, `$1${REDACTED}`],
  [/([?&]X-Amz-(?:Signature|Credential|Security-Token)=)[^&\s"']+/gi, `$1${REDACTED}`],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}/g, REDACTED],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{35}/g, REDACTED],
  // R0-19: Arnesa keys and device tokens
  [/(?:ak|ad)_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g, REDACTED],
  [/\barnesa_[A-Za-z0-9_-]+/g, REDACTED],
];

/** The value patterns of `redact`, handed to `@arnesa/compile` as data so it keeps no CLI dependency. */
export const SECRET_PATTERNS: readonly RegExp[] = TEXT_PATTERNS.map(([re]) => re);

/**
 * Single redaction function that masks credential and secret patterns.
 * Applied to every outgoing string or data structure.
 */
export function redact<T>(value: T): T;
export function redact(value: unknown): unknown {
  if (typeof value === 'string') {
    return TEXT_PATTERNS.reduce((out, [re, to]) => out.replace(re, to), value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((v: unknown): unknown => redact(v));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = redact(v);
  }
  return out;
}

/** Key names that hold a credential; the same words the compile readers screen on. */
const SECRET_KEY =
  /token|secret|key|password|passwd|credential|auth|bearer|cookie|session|dsn|connection/i;

/** `"<key>": <scalar>`; the key is bounded so a hostile line cannot make the match quadratic. */
const JSON_PAIR = /"([^"\\\n]{0,100})"(\s{0,16}:\s{0,16})(?:"(?:[^"\\]|\\.)*"|[^\s,{}[\]"]+)/g;

/** `"<key>": [` opening an array whose elements may span several lines. */
const JSON_ARRAY_OPEN = /"([^"\\\n]{0,100})"\s*:\s*\[/g;

/** Longest line `maskJsonSecrets` looks into; a longer line is not shown at all. */
const MAX_LINE = 4096;

/** Set while a secret-named JSON key has opened a multi-line array; its string elements are masked. */
let jsonInSecretArray = false;

/**
 * For a printed line of a JSON file the user already had: the value of every secret-named key becomes
 * `"[redacted]"`, and string elements of an array opened by a secret-named key are masked too. Only
 * what is shown changes, never the file. Pattern redaction alone misses a plain
 * `"DB_PASSWORD": "hunter2"`, which no pattern can tell from any other string.
 *
 * The mask is stateful across the lines of one diff: once a secret-named key opens an array, the
 * following string elements are masked until the array closes. A fresh top-level key resets the
 * state, so state never leaks from one diff into the next.
 */
export function maskJsonSecrets(line: string): string {
  if (line.length > MAX_LINE) return `[a line of ${line.length} characters is not shown]`;
  if (jsonInSecretArray) {
    if (/^\s*"[^"\\\n]{0,100}"\s*:/.test(line))
      jsonInSecretArray = false; // new top-level key
    else {
      const masked = line.replace(/"(?:[^"\\]|\\.)*"/g, `"${REDACTED}"`);
      if (line.includes(']')) jsonInSecretArray = false;
      return masked;
    }
  }
  let opened = false;
  for (const m of line.matchAll(JSON_ARRAY_OPEN)) {
    if (m[1] && SECRET_KEY.test(m[1])) {
      opened = true;
      break;
    }
  }
  if (opened) {
    jsonInSecretArray = true;
    const idx = line.indexOf('[');
    const head = line.slice(0, idx + 1);
    const tail = line.slice(idx + 1).replace(/"(?:[^"\\]|\\.)*"/g, `"${REDACTED}"`);
    if (line.includes(']')) jsonInSecretArray = false;
    return head + tail;
  }
  return line.replace(JSON_PAIR, (whole: string, key: string, colon: string) =>
    SECRET_KEY.test(key) ? `"${key}"${colon}"${REDACTED}"` : whole,
  );
}

/** Mask the value of a secret-named `key = "value"` / `key = 'value'` line in a printed TOML diff. */
export function maskTomlSecrets(line: string): string {
  return line.replace(
    /^(\s*)([A-Za-z_][\w.-]{0,100})(\s*=\s*)("((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|[^\s#;]+)/,
    (whole: string, indent: string, key: string, eq: string, value: string) => {
      if (!SECRET_KEY.test(key)) return whole;
      const quoted = /^["']/.test(value);
      const q = quoted ? value[0] : '';
      return `${indent}${key}${eq}${q}${REDACTED}${q}`;
    },
  );
}

// ANSI escape sequences
const ANSI_PATTERN = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;

// Bidirectional overrides and isolate formatting characters
const BIDI_PATTERN = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;

// Control characters (excluding standard whitespace \t, \n, \r)
const CONTROL_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g;

/**
 * Strips control, ANSI and bidirectional characters.
 * If max is specified and the cleaned text exceeds max, throws an error
 * (per spec: a command too long to show in full SHALL be refused, not shortened).
 */
export function sanitizeForDisplay(text: string, max?: number): string {
  const cleaned = text
    .replace(ANSI_PATTERN, '')
    .replace(BIDI_PATTERN, '')
    .replace(CONTROL_PATTERN, '');

  if (typeof max === 'number' && max > 0 && cleaned.length > max) {
    throw new Error(`Text exceeds display limit of ${max} characters (${cleaned.length} chars)`);
  }
  return cleaned;
}

/** A line of a diff of the user's own file, ready to print: no control sequences, no secrets. */
export function displayDiffLine(path: string, line: string): string {
  const clean = sanitizeForDisplay(line);
  const masked = /\.toml$/i.test(path)
    ? maskTomlSecrets(clean)
    : /\.jsonc?$/i.test(path)
      ? maskJsonSecrets(clean)
      : clean;
  return redact(masked);
}
