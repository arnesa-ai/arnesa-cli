import { parseJsonSafe, parseYamlFrontmatter, type Component } from '@arnesa/phf';
import type { CompileSource } from './types';
import { normalizeBreaks, text } from './safe';

export interface McpServer {
  transport: 'stdio' | 'http' | 'sse';
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

export interface HookEntry {
  event: string;
  /** The array element of the event, copied as the source wrote it. */
  entry: Record<string, unknown>;
  /** `command`, `http` or `prompt` handlers inside it. */
  handlers: { type: string; command?: string; url?: string }[];
}

export function readText(source: CompileSource, path: string): string | null {
  const entry = source.tree.get(path);
  return entry?.bytes ? text(entry.bytes) : null;
}

/**
 * Frontmatter data and the body after it (the whole text when there is no frontmatter). `problem` is set when the text
 * opens a frontmatter block that cannot be parsed: `data` is then null, which a caller must not read as "no fields".
 * A lone CR, U+2028 or U+2029 in the body becomes LF.
 */
export function splitFrontmatter(raw: string, path: string) {
  const { data, problem } = parseYamlFrontmatter(raw, path);
  if (!data) {
    return { data: null as Record<string, unknown> | null, body: normalizeBreaks(raw), problem };
  }
  const lines = raw.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === '---');
  const end = lines.findIndex((l, i) => i > start && l.trim() === '---');
  const body = lines
    .slice(end + 1)
    .join('\n')
    .replace(/^\n+/, '');
  return { data, problem, body: normalizeBreaks(body) };
}

const isStringMap = (v: unknown): v is Record<string, string> =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.values(v).every((x) => typeof x === 'string');

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');

function json(source: CompileSource, path: string) {
  const entry = source.tree.get(path);
  if (!entry?.bytes) return null;
  const { data, problem } = parseJsonSafe(entry.bytes, path, true);
  return problem ? null : (data as Record<string, unknown> | null);
}

/** One server of a Claude-style `mcpServers` block; null with a reason when it cannot be used. */
export function parseMcpServer(
  source: CompileSource,
  component: Component,
): { server: McpServer } | { problem: string } {
  const file = json(source, component.path);
  const block = file?.mcpServers;
  if (!block || typeof block !== 'object') return { problem: 'no mcpServers block in the source' };
  const cfg = (block as Record<string, unknown>)[component.name] as
    | Record<string, unknown>
    | undefined;
  if (!cfg || typeof cfg !== 'object') return { problem: 'server not found in the source' };

  const declared = typeof cfg.type === 'string' ? cfg.type : cfg.transport;
  const type = declared === 'streamable-http' ? 'http' : declared;
  if (cfg.args !== undefined && !isStringArray(cfg.args)) {
    return { problem: 'args must be an array of strings' };
  }
  if (cfg.env !== undefined && !isStringMap(cfg.env)) {
    return { problem: 'env values must be strings' };
  }
  if (cfg.headers !== undefined && !isStringMap(cfg.headers)) {
    return { problem: 'headers values must be strings' };
  }
  const common = {
    ...(isStringArray(cfg.args) ? { args: cfg.args } : {}),
    ...(isStringMap(cfg.env) ? { env: cfg.env } : {}),
    ...(isStringMap(cfg.headers) ? { headers: cfg.headers } : {}),
  };
  if (typeof cfg.command === 'string' && (type === undefined || type === 'stdio')) {
    return { server: { transport: 'stdio', command: cfg.command, ...common } };
  }
  if (typeof cfg.url === 'string' && (type === 'http' || type === 'sse')) {
    return { server: { transport: type, url: cfg.url, ...common } };
  }
  if (typeof cfg.url === 'string' && type === undefined) {
    return { problem: 'a url without a type (the runtime would skip it)' };
  }
  return { problem: `unsupported transport ${String(type)}` };
}

/** The hook entry a detector component points at: the `index`-th element of its event array. */
export function parseHook(
  source: CompileSource,
  component: Component,
): { hook: HookEntry } | { problem: string } {
  const file = json(source, component.path);
  const root = (file?.hooks ?? file) as Record<string, unknown> | undefined;
  const event = component.event;
  const index = Number(/-(\d+)$/.exec(component.name)?.[1]) - 1;
  const list = event && root ? root[event] : undefined;
  const entry = Array.isArray(list)
    ? (list[index] as Record<string, unknown> | undefined)
    : undefined;
  if (!event || !entry || typeof entry !== 'object')
    return { problem: 'hook not found in the source' };
  const inner = Array.isArray(entry.hooks)
    ? (entry.hooks as unknown[]).filter(
        (h): h is Record<string, unknown> => !!h && typeof h === 'object' && !Array.isArray(h),
      )
    : [];
  const handlers = inner.map((h) => ({
    type: typeof h.type === 'string' ? h.type : 'command',
    ...(typeof h.command === 'string' ? { command: h.command } : {}),
    ...(typeof h.url === 'string' ? { url: h.url } : {}),
  }));
  return { hook: { event, entry, handlers } };
}
