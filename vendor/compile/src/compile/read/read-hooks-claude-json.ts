import type { Notice, TableEntry } from '../types';
import { parseJsonSafe } from '@arnesa/phf';
import { compareCodeUnit, utf8 } from '../safe';
import { canonicalPathForKind } from './canonical-paths';
import { classifyCommand, classifySecret } from './secrets';
import type { ProjectFiles, Reader } from './types';

const EVENT_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const notice = (
  entry: TableEntry,
  component: string | null,
  code: Notice['code'],
  message: string,
): Notice => ({
  kind: entry.kind,
  component,
  code,
  message,
});

/** Keys of a hook entry and of a handler that are carried over; any other key is dropped with a notice. */
const ENTRY_KEYS = new Set(['matcher', 'hooks']);
const HANDLER_KEYS = new Set([
  'type',
  'command',
  'url',
  'headers',
  'allowedEnvVars',
  'prompt',
  'model',
  'timeout',
  'statusMessage',
  'async',
  'asyncRewake',
  'once',
  'shell',
  'if',
]);
const MAX_DEPTH = 6;
const KEY_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** The path of the first string under `value` that is a secret (`.headers.Authorization`), or null. Too deep counts as a secret. */
function secretPath(
  value: unknown,
  key: string,
  patterns: readonly RegExp[],
  path: string,
  depth = 0,
): string | null {
  if (typeof value === 'string') {
    const hit =
      key === 'command' ? classifyCommand(value, patterns) : classifySecret(key, value, patterns);
    return hit ? path : null;
  }
  if (depth >= MAX_DEPTH && typeof value === 'object' && value !== null) return path;
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) {
      const hit = secretPath(v, key, patterns, `${path}[${i}]`, depth + 1);
      if (hit) return hit;
    }
  } else if (isObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      const hit = secretPath(v, k, patterns, `${path}.${k}`, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

/** The first handler field that holds a secret (`hooks[1].command`), or null. Names a field, never a value. */
function secretField(
  handlers: Record<string, unknown>[],
  patterns: readonly RegExp[],
): string | null {
  for (const [i, handler] of handlers.entries()) {
    for (const [key, value] of Object.entries(handler)) {
      const hit = secretPath(value, key, patterns, `hooks[${i}].${key}`);
      if (hit) return hit;
    }
  }
  return null;
}

/** `source` without the keys outside `allowed`; the dropped key names (only plain names) are added to `dropped`. */
function onlyKeys(
  source: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  dropped: Set<string>,
): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (allowed.has(key)) kept[key] = value;
    else dropped.add(KEY_NAME.test(key) ? key : 'a field with an unusable name');
  }
  return kept;
}

/**
 * Keeps only the `hooks` key of the settings file as `hooks/hooks.json`; permissions, env and the rest are not read.
 * A hook entry with a secret in a command, a URL or a header is left out whole (design D6).
 */
export const readHooksClaudeJson: Reader = (entry, files: ProjectFiles, ctx) => {
  const none = { files: new Map(), notices: [] as Notice[] };
  const path = entry.path ?? '';
  const file = files.get(path);
  if (!file) return none;
  const { data, problem } = parseJsonSafe(file.bytes, path, true);
  if (problem) {
    return {
      files: new Map(),
      notices: [notice(entry, null, 'PARSE_PROBLEM', `Could not parse ${path}`)],
    };
  }
  const block = isObject(data) ? data[entry.key ?? 'hooks'] : undefined;
  if (!isObject(block)) return none;

  const patterns = ctx?.secretPatterns ?? [];
  const notices: Notice[] = [];
  const kept: Record<string, unknown[]> = Object.create(null) as Record<string, unknown[]>;
  for (const event of Object.keys(block).sort(compareCodeUnit)) {
    const list = block[event];
    if (!EVENT_NAME.test(event)) {
      notices.push(notice(entry, event, 'INVALID_NAME', 'The event name cannot be used.'));
      continue;
    }
    if (!Array.isArray(list)) {
      notices.push(notice(entry, event, 'NOT_CONVERTIBLE', 'The event is not a list of hooks.'));
      continue;
    }
    list.forEach((item: unknown, index) => {
      const name = `${event}-${index + 1}`;
      if (!isObject(item) || !Array.isArray(item.hooks)) {
        notices.push(notice(entry, name, 'NOT_CONVERTIBLE', 'The hook has no list of handlers.'));
        return;
      }
      const dropped = new Set<string>();
      const shell = onlyKeys(item, ENTRY_KEYS, dropped);
      const handlers = item.hooks.flatMap((h: unknown) => {
        if (isObject(h)) return [onlyKeys(h, HANDLER_KEYS, dropped)];
        notices.push(
          notice(entry, name, 'NOT_CONVERTIBLE', 'A handler is not an object and was left out.'),
        );
        return [];
      });
      if (handlers.length === 0 && item.hooks.length > 0) return;
      const field =
        typeof shell.matcher === 'string' && classifySecret('matcher', shell.matcher, patterns)
          ? 'matcher'
          : secretField(handlers, patterns);
      if (field) {
        notices.push(
          notice(
            entry,
            name,
            'SECRET_VALUE',
            `A secret was found in ${field}; the hook is left out.`,
          ),
        );
        return;
      }
      if (dropped.size > 0) {
        const keys = [...dropped].sort(compareCodeUnit).join(', ');
        notices.push(notice(entry, name, 'NOT_CONVERTIBLE', `Field not carried over: ${keys}.`));
      }
      (kept[event] ??= []).push({ ...shell, hooks: handlers });
    });
  }
  if (Object.keys(kept).length === 0) return { files: new Map(), notices };
  const bytes = utf8(`${JSON.stringify({ hooks: kept }, null, 2)}\n`);
  return {
    files: new Map([[canonicalPathForKind(entry.kind, ''), { bytes, executable: false }]]),
    notices,
  };
};
