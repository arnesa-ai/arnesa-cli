/**
 * packages/phf/src/sanitizer.ts
 *
 * Sanitization and redaction for untrusted component names and descriptions.
 * (NFC, control, bidi, format characters removed, length caps, redaction patterns).
 */

/* eslint-disable no-control-regex */
const CONTROL_AND_BIDI_CHARS = new RegExp(
  '[\\x00-\\x1F\\x7F-\\x9F\\u202A-\\u202E\\u2066-\\u2069\\u200B-\\u200D\\uFEFF\\u200E\\u200F\\u00AD\\u2060]',
  'g',
);
/* eslint-enable no-control-regex */

const SECRET_PATTERNS = [
  /sk-[a-zA-Z0-9_-]{20,}/g,
  /sk-live-[a-zA-Z0-9_-]+/gi,
  /ghp_[a-zA-Z0-9]{20,}/g,
  /github_pat_[a-zA-Z0-9_]{20,}/g,
  /xox[baprs]-[a-zA-Z0-9-]{10,}/g,
  /re_[a-zA-Z0-9]{20,}/g,
];

export function sanitizeText(text: string, maxLength: number): string {
  if (!text || typeof text !== 'string') return '';

  // 1. NFC normalization
  let clean = text.normalize('NFC');

  // 2. Remove control, bidi, zero-width, format characters
  clean = clean.replace(CONTROL_AND_BIDI_CHARS, '');

  // 3. Secret redaction
  for (const pattern of SECRET_PATTERNS) {
    clean = clean.replace(pattern, '[REDACTED]');
  }

  // 4. Collapse whitespace
  clean = clean.trim().replace(/\s+/g, ' ');

  // 5. Length cap
  if (clean.length > maxLength) {
    clean = clean.slice(0, maxLength).trim();
  }

  return clean;
}

export function sanitizeName(name: string): string {
  return sanitizeText(name, 100);
}

export function sanitizeDescription(desc: string | undefined): string | undefined {
  if (!desc) return undefined;
  const s = sanitizeText(desc, 300);
  return s.length > 0 ? s : undefined;
}
