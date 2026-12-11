import { splitFrontmatter } from '../normalize';
import { compareCodeUnit, LINE_BREAK, text as decodeText, utf8 } from '../safe';
import type { Notice, TableEntry } from '../types';
import { canonicalPathForKind } from './canonical-paths';
import type { ProjectFiles } from './types';

// The block markers `arnesa install` writes (packages/cli/src/install/merge.ts):
//   <!-- arnesa:begin <blockId> install=<id> -->  ...  <!-- arnesa:end <blockId> -->
//   # arnesa:begin <blockId> install=<id>         ...  # arnesa:end <blockId>
const MARKER_LINE = /^\s*(<!--\s*arnesa:|#\s*arnesa:)/i;
const BEGIN_LINE = /^(?:<!-- |# )arnesa:begin (\S+)(?: install=\w+)?(?: -->)?$/;
const END_LINE = /^(?:<!-- |# )arnesa:end (\S+)(?: -->)?$/;

// Every separator a multiline `^` sees (the CLI matches markers with the `m` flag), so a lone CR or U+2028 cannot hide a marker line.
const lines = (text: string): string[] => text.split(LINE_BREAK);

export function isValidName(name: string): boolean {
  return name !== '__proto__' && name !== 'constructor' && name !== 'prototype';
}

const KEY_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

export function safeKeyName(key: string): string {
  return KEY_NAME.test(key) ? key : 'a field with an unusable name';
}

/** True when any line looks like an Arnesa marker: a user file must not be able to forge an Arnesa block. */
export function hasArnesaMarker(text: string): boolean {
  return lines(text).some((line) => MARKER_LINE.test(line));
}

/** Walks the marker lines once: the text without well-formed blocks, and whether any marker is malformed or unpaired. */
function scanBlocks(text: string): { kept: string; forged: boolean } {
  const kept: string[] = [];
  let open: string | null = null;
  let forged = false;
  for (const line of lines(text)) {
    if (!MARKER_LINE.test(line)) {
      if (open === null) kept.push(line);
      continue;
    }
    const trimmed = line.trim();
    const begin = BEGIN_LINE.exec(trimmed);
    const end = END_LINE.exec(trimmed);
    if (begin && open === null) open = begin[1] ?? null;
    else if (end && open !== null && end[1] === open) open = null;
    else forged = true;
  }
  return { kept: kept.join('\n'), forged: forged || open !== null };
}

/** True when markers are present but are not well-formed begin/end pairs of the same block id. */
export const hasForgedArnesaMarker = (text: string): boolean => scanBlocks(text).forged;

/** Removes well-formed Arnesa blocks (Arnesa-installed content is handled elsewhere). */
export const stripArnesaBlocks = (text: string): string => scanBlocks(text).kept;

export function fileText(
  files: ReadonlyMap<string, { bytes: Uint8Array }>,
  path: string,
): string | null {
  const file = files.get(path);
  return file ? decodeText(file.bytes) : null;
}

/** True when the file holds nothing but import lines (`@AGENTS.md`): there is no content of its own to migrate (design Q-1). */
export function isImportOnly(text: string): boolean {
  const all = lines(text);
  let start = all.findIndex((l) => l.trim() !== '');
  if (start === -1) return true;
  // `---` is frontmatter only on the first non-empty line, closed by the next `---`; an unterminated block swallows the rest.
  if (all[start]!.trim() === '---') {
    const close = all.findIndex((l, j) => j > start && l.trim() === '---');
    if (close === -1) return true;
    start = close + 1;
  }
  return all.slice(start).every((l) => l.trim() === '' || l.trim().startsWith('@'));
}

/** The canonical rule name of a shared file: its lower-cased stem (`AGENTS.md` gives `agents`, `CLAUDE.md` gives `claude`). */
export const ruleNameFromPath = (path: string): string =>
  (path.split('/').pop() ?? '').replace(/\.md$/i, '').toLowerCase();

/**
 * Reads each source-only `readFrom` file of `entry` (the user's root CLAUDE.md) as one rule into `result`:
 * Arnesa blocks stripped, a forged marker refuses the file, an import-only file is skipped with a note.
 */
export function readFromRules(
  entry: TableEntry,
  files: ProjectFiles,
  result: Map<string, { bytes: Uint8Array; executable?: boolean }>,
): Notice[] {
  const notices: Notice[] = [];
  for (const path of [...(entry.readFrom ?? [])].sort(compareCodeUnit)) {
    const text = fileText(files, path);
    if (!text) continue;
    const name = ruleNameFromPath(path);
    const canonicalPath = canonicalPathForKind(entry.kind, name);
    const refuse = (message: string) =>
      notices.push({ kind: entry.kind, component: name, code: 'NOT_CONVERTIBLE', message });
    const stripped = stripArnesaBlocks(text);
    if (hasForgedArnesaMarker(text)) {
      refuse('Source file contains a forged Arnesa marker and cannot be converted.');
    } else if (isImportOnly(stripped)) {
      refuse(`${path} only imports another file; nothing to migrate`);
    } else if (result.has(canonicalPath)) {
      refuse(`Two components write different content to ${canonicalPath}; the first is kept.`);
    } else {
      const body = splitFrontmatter(stripped, path).body.trim();
      result.set(canonicalPath, { bytes: utf8(`${body}\n`), executable: false });
    }
  }
  return notices;
}

/** Splits a destination template at its placeholders: the fixed text before `{` and after `}`. */
export function extractSourcePrefixAndSuffix(pathTemplate: string): {
  prefix: string;
  suffix: string;
} {
  const first = pathTemplate.indexOf('{');
  const last = pathTemplate.lastIndexOf('}');
  if (first === -1 || last <= first) return { prefix: pathTemplate, suffix: '' };
  return { prefix: pathTemplate.slice(0, first), suffix: pathTemplate.slice(last + 1) };
}

/**
 * The canonical (Claude-shaped) rule: `description` and `paths` frontmatter only when there is something to say,
 * otherwise just the body. Readers of runtime-specific rule files all end here.
 */
export function canonicalRuleText(
  description: string,
  paths: readonly string[],
  body: string,
): string {
  const front = [
    ...(description ? [`description: ${JSON.stringify(description)}`] : []),
    ...(paths.length > 0 ? [`paths: ${JSON.stringify(paths)}`] : []),
  ];
  const text = `${body.trim()}\n`;
  return front.length > 0 ? `---\n${front.join('\n')}\n---\n${text}` : text;
}

/** Splits a comma-joined glob string without cutting inside braces (`src/{a,b}/**`). */
export function splitGlobs(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of value) {
    if (ch === '{') depth += 1;
    if (ch === '}') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      out.push(current);
      current = '';
    } else current += ch;
  }
  out.push(current);
  return out.map((g) => g.trim()).filter((g) => g.length > 0);
}
