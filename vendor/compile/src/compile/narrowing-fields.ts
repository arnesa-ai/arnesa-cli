import { compareCodeUnit } from './safe';

/** Fields that narrow what a subagent, command or MCP server may do (design D12). One list for every reader and writer. */
export const NARROWING_FIELDS = [
  'allowed-tools',
  'allowedTools',
  'allowed_tools',
  'approval_policy',
  'disabledTools',
  'disabled_tools',
  'disallowedTools',
  'disallowed_tools',
  'enabledTools',
  'enabled_tools',
  'excludeTools',
  'includeTools',
  'permission',
  'permissionMode',
  'permissions',
  'readOnly',
  'read_only',
  'readonly',
  'sandbox_mode',
  'tools',
] as const;

const NARROWING = new Set<string>(NARROWING_FIELDS);

/** The narrowing fields among `keys`, ordered by code unit. */
export const narrowingKeys = (keys: Iterable<string>): string[] =>
  [...keys].filter((k) => NARROWING.has(k)).sort(compareCodeUnit);

/** Fields whose value is a list of tool names (a string is a comma-joined list); a map such as `{write: false}` is another shape. */
export const LIST_NARROWING_FIELDS: ReadonlySet<string> = new Set([
  'tools',
  'allowed-tools',
  'disallowedTools',
]);

const KEY_IN_LINE = new RegExp(
  `(?:^|[{,])[ \\t]*["']?(${NARROWING_FIELDS.join('|')})["']?[ \\t]*:`,
  'g',
);

/**
 * Narrowing keys that start a line (or a flow-mapping entry) of `lines`, found without a YAML parser: the fallback for
 * a frontmatter block that does not parse. Over-reporting is intended.
 */
export function narrowingKeysInLines(lines: Iterable<string>): string[] {
  const found = new Set<string>();
  for (const line of lines) {
    for (const m of line.matchAll(KEY_IN_LINE)) found.add(m[1] as string);
  }
  return [...found].sort(compareCodeUnit);
}
