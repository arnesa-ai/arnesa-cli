import { createHash } from 'node:crypto';

/**
 * Destinations the CLI is allowed to write (design decision 11). The CLI carries the same list;
 * a parity test keeps them equal. A trailing `/` is a directory prefix, anything else is one file.
 */
export const ALLOWED_DESTINATIONS = [
  '.claude/',
  '.codex/',
  '.opencode/',
  '.agents/',
  '.cursor/',
  '.gemini/',
  '.arnesa/',
  '.github/skills/',
  '.github/instructions/',
  '.github/prompts/',
  '.github/agents/',
  '.github/hooks/',
  '.github/copilot-instructions.md',
  '.github/mcp.json',
  '.github/lsp.json',
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  '.mcp.json',
  'opencode.json',
  'opencode.jsonc',
  '.devin/skills/',
  '.devin/agents/',
  '.devin/mcp_config.json',
  '.kilo/skills/',
  '.kilo/agents/',
  '.kilo/commands/',
  '.kilo/kilo.json',
  '.kiro/steering/',
  '.kiro/skills/',
  '.kiro/agents/',
  '.kiro/settings/mcp.json',
  '.qwen/rules/',
  '.qwen/skills/',
  '.qwen/agents/',
  '.qwen/commands/',
  '.qwen/settings.json',
  '.cline/skills/',
  '.clinerules/',
  '.amp/settings.json',
  '.zcode/skills/',
  '.zcode/config.json',
  '.pi/skills/',
  '.pi/prompts/',
  '.pi/mcp.json',
  '.omp/skills/',
  '.omp/agents/',
  '.omp/commands/',
  '.omp/mcp.json',
  '.dsh/skills/',
  '.hermes/skills/',
] as const;

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** True when any character is below U+0020; `strict: false` allows tab, line feed and carriage return. */
export const hasControlChar = (s: string, strict = true): boolean =>
  [...s].some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 && (strict || ![9, 10, 13].includes(code));
  });

export const sha256 = (data: Uint8Array | string): string =>
  createHash('sha256').update(data).digest('hex');

/** A component name that may be placed in a path: no separator, no dot segment, no reserved name. */
export function isSafeName(name: string): boolean {
  return NAME_PATTERN.test(name) && !name.includes('..') && !WINDOWS_RESERVED.test(name);
}

/** Why a destination path is refused, or null when it may be written. */
export function destinationProblem(path: string): string | null {
  if (path.length === 0 || path.length > 240) return 'length';
  if (
    path.startsWith('/') ||
    path.includes('\\') ||
    path.includes('\0') ||
    /^[A-Za-z]:/.test(path)
  ) {
    return 'not relative';
  }
  const segments = path.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') return 'dot or empty segment';
    if (segment.toLowerCase() === '.git') return '.git segment';
    if (WINDOWS_RESERVED.test(segment)) return 'reserved name';
    if (/[. ]$/.test(segment)) return 'trailing dot or space';
    if (/[<>:"|?*]/.test(segment) || hasControlChar(segment)) return 'forbidden character';
  }
  const allowed = ALLOWED_DESTINATIONS.some((entry) =>
    entry.endsWith('/') ? path.startsWith(entry) : path === entry,
  );
  return allowed ? null : 'outside the allow-list';
}

/** JSON with sorted keys and no whitespace: equal values always give equal bytes. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * String order by UTF-16 code unit, never by locale (review R1-08): two machines must
 * compute the same manifest hash for the same items, and `localeCompare` differs between
 * locales. The same helper exists in `packages/cli/src/profile/profile.ts`; the contract
 * tests pin one literal hash on both sides.
 */
export { compareCodeUnit } from '@arnesa/phf';

/** Every line separator a multiline `^` sees: CRLF, a lone CR, U+2028 and U+2029 as well as LF. */
export const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/;
export const normalizeBreaks = (text: string): string =>
  text.replace(/\r\n|[\r\u2028\u2029]/g, '\n');

export const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
export const text = (bytes: Uint8Array): string => new TextDecoder('utf-8').decode(bytes);

/** Fills `{name}` and `{slug}`; an unknown placeholder is a table error. */
export function fillTemplate(template: string, values: { name: string; slug: string }): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    if (key !== 'name' && key !== 'slug') throw new Error(`Unknown placeholder {${key}}`);
    return values[key];
  });
}
