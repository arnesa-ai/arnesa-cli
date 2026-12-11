import { parseJsonSafe } from '@arnesa/phf';
import type { Notice, TableEntry } from '../types';
import { narrowingKeys } from '../narrowing-fields';
import { compareCodeUnit, utf8 } from '../safe';
import { parseToml } from '../toml';
import { canonicalPathForKind } from './canonical-paths';
import { fileText, hasForgedArnesaMarker, isValidName, safeKeyName } from './shared';
import { classifyArgs, classifyCommand, classifySecret } from './secrets';
import type { ProjectFiles, ReadContext, Reader } from './types';

type Out = ReturnType<Reader>;

/** A server in the canonical Claude shape (what `parseMcpServer` accepts). */
export type Server =
  | { command: string; args?: string[]; env?: Record<string, string> }
  | { type: 'http' | 'sse'; url: string; headers?: Record<string, string> };

/** A format parser returns the server and the keys it consumed, or the name of what is wrong (never a value). */
export type ServerParse = { server: Server; used: string[] } | { problem: string };
export type ServerParser = (raw: Record<string, unknown>) => ServerParse;

const SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const FLAG_KEYS = ['disabled', 'enabled'];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');
const isStringMap = (v: unknown): v is Record<string, string> =>
  isObject(v) && Object.values(v).every((x) => typeof x === 'string');

/** `command`, optional `args` and an environment map under `envKey`. */
export function stdioServer(raw: Record<string, unknown>, envKey = 'env'): ServerParse {
  if (typeof raw.command !== 'string') return { problem: 'command must be a string' };
  const server: { command: string; args?: string[]; env?: Record<string, string> } = {
    command: raw.command,
  };
  const used = ['command'];
  if (raw.args !== undefined) {
    if (!isStringArray(raw.args)) return { problem: 'args must be an array of strings' };
    server.args = raw.args;
    used.push('args');
  }
  if (raw[envKey] !== undefined) {
    if (!isStringMap(raw[envKey])) return { problem: `${envKey} must be a map of strings` };
    server.env = raw[envKey];
    used.push(envKey);
  }
  return { server, used };
}

/** `url` plus optional headers under `headersKey`; `used` lists extra keys the caller consumed. */
export function remoteServer(
  raw: Record<string, unknown>,
  type: 'http' | 'sse',
  opts: { urlKey?: string; headersKey?: string; used?: string[] } = {},
): ServerParse {
  const urlKey = opts.urlKey ?? 'url';
  const headersKey = opts.headersKey ?? 'headers';
  const url = raw[urlKey];
  if (typeof url !== 'string') return { problem: `${urlKey} must be a string` };
  const server: { type: 'http' | 'sse'; url: string; headers?: Record<string, string> } = {
    type,
    url,
  };
  const used = [urlKey, ...(opts.used ?? [])];
  if (raw[headersKey] !== undefined) {
    if (!isStringMap(raw[headersKey])) return { problem: `${headersKey} must be a map of strings` };
    server.headers = raw[headersKey];
    used.push(headersKey);
  }
  return { server, used };
}

const notConvertible = (entry: TableEntry, component: string | null, message: string): Notice => ({
  kind: entry.kind,
  component,
  code: 'NOT_CONVERTIBLE',
  message,
});

const secretNotice = (entry: TableEntry, name: string, message: string): Notice => ({
  kind: entry.kind,
  component: name,
  code: 'SECRET_VALUE',
  message,
});

/** Entries of an env or headers map that are not secrets; the dropped keys go to `dropped`. */
function withoutSecrets(
  map: Record<string, string>,
  patterns: readonly RegExp[],
  dropped: string[],
): Record<string, string> | undefined {
  const kept: Record<string, string> = {};
  for (const [key, value] of Object.entries(map)) {
    if (classifySecret(key, value, patterns)) dropped.push(key);
    else kept[key] = value;
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/**
 * A secret in the command, an argument or the URL leaves the server out; a secret env or header value is dropped
 * and the server stays. The notices name fields and positions, never values. Returns null when the server is left out.
 */
function screenSecrets(
  entry: TableEntry,
  name: string,
  server: Server,
  patterns: readonly RegExp[],
  notices: Notice[],
): Server | null {
  const dropped: string[] = [];
  let screened: Server;
  if ('command' in server) {
    if (classifyCommand(server.command, patterns)) {
      notices.push(
        secretNotice(entry, name, 'A secret was found in command; the server is left out.'),
      );
      return null;
    }
    const at = classifyArgs(server.args ?? [], patterns);
    if (at.length > 0) {
      const where = at.map((i) => `args[${i}]`).join(', ');
      notices.push(
        secretNotice(entry, name, `A secret was found in ${where}; the server is left out.`),
      );
      return null;
    }
    const args = server.args ?? [];
    for (let i = 0; i < args.length; i += 1) {
      if (classifyCommand(args[i] ?? '', patterns)) {
        notices.push(
          secretNotice(entry, name, `A secret was found in args[${i}]; the server is left out.`),
        );
        return null;
      }
    }
    if (args.length > 0 && classifyCommand(args.join(' '), patterns)) {
      notices.push(
        secretNotice(entry, name, 'A secret was found in args; the server is left out.'),
      );
      return null;
    }
    const { env, ...rest } = server;
    const kept = env ? withoutSecrets(env, patterns, dropped) : undefined;
    screened = kept ? { ...rest, env: kept } : rest;
  } else {
    if (classifySecret('url', server.url, patterns)) {
      notices.push(secretNotice(entry, name, 'A secret was found in url; the server is left out.'));
      return null;
    }
    const { headers, ...rest } = server;
    const kept = headers ? withoutSecrets(headers, patterns, dropped) : undefined;
    screened = kept ? { ...rest, headers: kept } : rest;
  }
  const field = 'command' in server ? 'env' : 'headers';
  const displayed = [...new Set(dropped.map(safeKeyName))];
  for (const key of displayed) {
    notices.push(
      secretNotice(entry, name, `${field} ${key} was not copied; set it in the target runtime.`),
    );
  }
  return screened;
}

/** Checks every raw server, names the reason for each one left out, and returns the ones that survive. */
function collectServers(
  entry: TableEntry,
  rawServers: unknown,
  parse: ServerParser,
  notices: Notice[],
  ctx: ReadContext | undefined,
): Map<string, Server> {
  const servers = new Map<string, Server>();
  if (!isObject(rawServers)) return servers;
  for (const [name, raw] of Object.entries(rawServers)) {
    if (!SERVER_NAME.test(name) || !isValidName(name)) {
      notices.push({
        kind: entry.kind,
        component: name,
        code: 'INVALID_NAME',
        message: 'The name cannot be used in a path.',
      });
      continue;
    }
    if (!isObject(raw)) {
      notices.push(notConvertible(entry, name, 'The server is not an object.'));
      continue;
    }
    // Only an explicit `disabled: false` / `enabled: true` is read as on: any other value could mean off.
    const off = raw.disabled !== undefined && raw.disabled !== false;
    const unsure = raw.enabled !== undefined && raw.enabled !== true;
    if (off || unsure) {
      const flag =
        raw.disabled === true ? 'disabled: true' : raw.enabled === false ? 'enabled: false' : null;
      notices.push(
        notConvertible(
          entry,
          name,
          flag
            ? `The server is switched off (${flag}).`
            : 'The server has a disabled or enabled flag that is not a plain boolean.',
        ),
      );
      continue;
    }
    const narrowing = narrowingKeys(Object.keys(raw));
    if (narrowing.length > 0) {
      notices.push(
        notConvertible(entry, name, `Narrowing field not convertible: ${narrowing.join(', ')}.`),
      );
      continue;
    }
    const patterns = ctx?.secretPatterns ?? [];
    // An array-valued command is not a readable stdio server, but a secret inside it must still
    // leave the server out with SECRET_VALUE instead of a parse notice.
    if (Array.isArray(raw.command)) {
      const joined = String((raw.command as unknown[]).join(' '));
      if (classifyCommand(joined, patterns)) {
        notices.push(
          secretNotice(entry, name, 'A secret was found in command; the server is left out.'),
        );
        continue;
      }
    }
    const parsed = parse(raw);
    if ('problem' in parsed) {
      notices.push(notConvertible(entry, name, `Server left out: ${parsed.problem}.`));
      continue;
    }
    const known = new Set([...parsed.used, ...FLAG_KEYS]);
    const extra = Object.keys(raw)
      .filter((k) => !known.has(k))
      .sort(compareCodeUnit);
    if (extra.length > 0) {
      const displayed = [...new Set(extra.map(safeKeyName))];
      notices.push(notConvertible(entry, name, `Field not carried over: ${displayed.join(', ')}.`));
    }
    const screened = screenSecrets(entry, name, parsed.server, patterns, notices);
    if (screened) servers.set(name, screened);
  }
  return servers;
}

/** The single exit of every MCP reader: writes the canonical `.mcp.json`. */
export function finishServers(
  entry: TableEntry,
  servers: Map<string, Server>,
  notices: Notice[],
): Out {
  const files: Out['files'] = new Map();
  if (servers.size > 0) {
    const mcpServers: Record<string, Server> = Object.create(null) as Record<string, Server>;
    for (const name of [...servers.keys()].sort(compareCodeUnit)) {
      mcpServers[name] = servers.get(name) as Server;
    }
    const bytes = utf8(`${JSON.stringify({ mcpServers }, null, 2)}\n`);
    files.set(canonicalPathForKind(entry.kind, ''), { bytes, executable: false });
  }
  return { files, notices };
}

const NOTHING = (): Out => ({ files: new Map(), notices: [] });

/** Reads a JSON file; `pick` returns the server map from the parsed document. */
export function readJsonServers(
  entry: TableEntry,
  files: ProjectFiles,
  ctx: ReadContext | undefined,
  parse: ServerParser,
  pick: (doc: Record<string, unknown>, key: string) => unknown = (doc, key) => doc[key],
): Out {
  const path = entry.path ?? '';
  const file = files.get(path);
  if (!file) return NOTHING();
  const { data, problem } = parseJsonSafe(file.bytes, path, true);
  if (problem) {
    return {
      files: new Map(),
      notices: [
        {
          kind: entry.kind,
          component: null,
          code: 'PARSE_PROBLEM',
          message: `Could not parse ${path}`,
        },
      ],
    };
  }
  if (!isObject(data)) return NOTHING();
  const notices: Notice[] = [];
  const servers = collectServers(entry, pick(data, entry.key ?? 'mcpServers'), parse, notices, ctx);
  return finishServers(entry, servers, notices);
}

/** Reads the `[mcp_servers.<name>]` tables of a TOML file; a file with a forged Arnesa marker is refused whole. */
export function readTomlServers(
  entry: TableEntry,
  files: ProjectFiles,
  ctx: ReadContext | undefined,
  parse: ServerParser,
): Out {
  const path = entry.path ?? '';
  const file = files.get(path);
  if (!file) return NOTHING();
  const text = fileText(files, path) ?? '';
  if (hasForgedArnesaMarker(text)) {
    return {
      files: new Map(),
      notices: [
        notConvertible(entry, null, `${path} has a forged Arnesa marker; nothing was read.`),
      ],
    };
  }
  let doc: Record<string, unknown>;
  try {
    doc = parseToml(file.bytes, path);
  } catch (error) {
    const message = error instanceof Error ? error.message : `Could not parse ${path}`;
    return {
      files: new Map(),
      notices: [{ kind: entry.kind, component: null, code: 'PARSE_PROBLEM', message }],
    };
  }
  const notices: Notice[] = [];
  const servers = collectServers(entry, doc.mcp_servers, parse, notices, ctx);
  return finishServers(entry, servers, notices);
}
