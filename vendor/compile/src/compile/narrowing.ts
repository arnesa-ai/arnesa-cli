import type { Notice, TableEntry } from './types';
import { LIST_NARROWING_FIELDS, narrowingKeys, narrowingKeysInLines } from './narrowing-fields';
import { splitFrontmatter } from './normalize';
import { LINE_BREAK } from './safe';

export { NARROWING_FIELDS, narrowingKeys } from './narrowing-fields';

/** The lines of the frontmatter block of `raw`: from the opening `---` to the closing one (or the end of the text). */
function frontmatterLines(raw: string): string[] {
  const lines = raw.split(LINE_BREAK);
  const start = lines.findIndex((l) => l.trim() === '---');
  if (start === -1) return [];
  const end = lines.findIndex((l, i) => i > start && l.trim() === '---');
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

/**
 * A subagent or command whose frontmatter holds a narrowing field that `entry`'s format does not map with the same
 * meaning (`narrowingFields`) cannot be written or read without widening it: the notice names fields, never values.
 * A key counts as mapped only when the value has the shape the format reads (a list or a string for the tool lists,
 * not a map such as `{write: false}`).
 *
 * A frontmatter block that does not parse hides its fields, so such a file is left out too, unless the format maps
 * narrowing at all and every narrowing key a line scan finds is one of its mapped keys (the same runtime reads the same text).
 */
export function unmappedNarrowing(
  entry: TableEntry,
  component: string,
  raw: string,
  path = '',
): Notice | null {
  if (entry.kind !== 'subagent' && entry.kind !== 'command') return null;
  const mapped = new Set<string>(entry.narrowingFields);
  const refuse = (message: string): Notice => ({
    kind: entry.kind,
    component,
    code: 'NOT_CONVERTIBLE',
    message,
  });
  const { data, problem } = splitFrontmatter(raw, path);
  if (problem) {
    const seen = narrowingKeysInLines(frontmatterLines(raw));
    if (mapped.size > 0 && seen.every((k) => mapped.has(k))) return null;
    const found = seen.length > 0 ? ` (found: ${seen.join(', ')})` : '';
    return refuse(
      `Frontmatter could not be parsed; restrictions cannot be checked${found}; add the component by hand.`,
    );
  }
  const values = data ?? {};
  const fields = narrowingKeys(Object.keys(values)).filter((k) => {
    const value = values[k];
    const listShape = typeof value === 'string' || Array.isArray(value);
    return !(mapped.has(k) && (listShape || !LIST_NARROWING_FIELDS.has(k)));
  });
  return fields.length === 0
    ? null
    : refuse(
        `Field that narrows what it may do is not mapped: ${fields.join(', ')}; add the component by hand.`,
      );
}
