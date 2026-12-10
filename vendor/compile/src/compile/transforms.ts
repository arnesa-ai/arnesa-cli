import type { Component } from '@arnesa/phf';
import { parseHook, parseMcpServer, readText, splitFrontmatter, type McpServer } from './normalize';
import { unmappedNarrowing } from './narrowing';
import {
  canonicalJson,
  compareCodeUnit,
  destinationProblem,
  fillTemplate,
  hasControlChar,
  isSafeName,
  sha256,
  utf8,
} from './safe';
import type { CompileSource, ComponentKind, Gate, Notice, OutputItem, TableEntry } from './types';

export interface TransformContext {
  source: CompileSource;
  entry: TableEntry;
}
export interface TransformOutput {
  items: OutputItem[];
  notices: Notice[];
}
/** A transform turns every component of one kind into output items; it knows no runtime by name. */
export type Transform = (
  components: readonly Component[],
  ctx: TransformContext,
) => TransformOutput;

const SERVER_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const EXECUTABLE_DIRECTORY = /(^|\/)(scripts|hooks)\//;
const PLUGIN_ROOT = '${CLAUDE_PLUGIN_ROOT}';

const empty = (): TransformOutput => ({ items: [], notices: [] });

function notice(
  kind: ComponentKind,
  component: string | null,
  code: Notice['code'],
  message: string,
): Notice {
  return { kind, component, code, message };
}

/** The destination for a component, or a notice when the name or the path is refused. */
function destination(
  c: Component,
  ctx: TransformContext,
  template = ctx.entry.path ?? '',
): { path: string } | { notice: Notice } {
  if (!isSafeName(c.name)) {
    return { notice: notice(c.kind, c.name, 'INVALID_NAME', 'The name cannot be used in a path.') };
  }
  // A local (user-owned) source keeps the user's own file name: no `{slug}-` prefix.
  const path = ctx.source.local
    ? fillTemplate(template.replace('{slug}-', ''), { name: c.name, slug: ctx.source.slug })
    : fillTemplate(template, { name: c.name, slug: ctx.source.slug });
  const problem = destinationProblem(path.endsWith('/') ? `${path}x` : path);
  return problem
    ? {
        notice: notice(
          c.kind,
          c.name,
          'UNVERIFIED_DESTINATION',
          `Destination refused: ${problem}.`,
        ),
      }
    : { path };
}

const fileItem = (
  kind: ComponentKind | 'license',
  component: string | null,
  path: string,
  bytes: Uint8Array,
  executable = false,
  gate?: Gate,
): OutputItem => ({
  kind,
  component,
  path,
  mode: 'create',
  bytes,
  executable,
  sha256: sha256(bytes),
  ...(gate ? { gate } : {}),
});

function mergeItem(
  c: Component,
  path: string,
  key: string,
  value: Record<string, unknown>,
  gate?: Gate,
  entryDepth?: number,
): OutputItem {
  return {
    kind: c.kind,
    component: c.name,
    path,
    mode: 'merge-json',
    key,
    value,
    sha256: sha256(canonicalJson({ key, value })),
    ...(gate ? { gate } : {}),
    ...(entryDepth !== undefined ? { entryDepth } : {}),
  };
}

function blockItem(
  c: Component,
  path: string,
  blockId: string,
  comment: 'html' | 'hash',
  body: string,
  gate?: Gate,
): OutputItem {
  return {
    kind: c.kind,
    component: c.name,
    path,
    mode: 'block',
    blockId,
    comment,
    text: body,
    sha256: sha256(body),
    ...(gate ? { gate } : {}),
  };
}

const sourceBytes = (source: CompileSource, path: string) => source.tree.get(path)?.bytes ?? null;

/** Local sources only (a catalog install stays byte-identical): a restriction the target format cannot hold leaves the component out (design D12). */
function leftOutForRestriction(c: Component, ctx: TransformContext): Notice | null {
  if (!ctx.source.local) return null;
  const raw = readText(ctx.source, c.path);
  return raw === null ? null : unmappedNarrowing(ctx.entry, c.name, raw, c.path);
}

// ---- text formats -----------------------------------------------------------------------------

const copyFile: Transform = (components, ctx) => {
  const out = empty();
  for (const c of components) {
    const dest = destination(c, ctx);
    const bytes = sourceBytes(ctx.source, c.path);
    const restricted = leftOutForRestriction(c, ctx);
    if ('notice' in dest) out.notices.push(dest.notice);
    else if (!bytes) {
      out.notices.push(notice(c.kind, c.name, 'PARSE_PROBLEM', 'The source file has no content.'));
    } else if (restricted) out.notices.push(restricted);
    else out.items.push(fileItem(c.kind, c.name, dest.path, bytes));
  }
  return out;
};

/** A plain-markdown destination: the body without the source frontmatter, which that runtime would show as text. */
const bodyFile: Transform = (components, ctx) => {
  const out = empty();
  for (const c of components) {
    const dest = destination(c, ctx);
    const parts = ruleParts(c, ctx);
    const restricted = leftOutForRestriction(c, ctx);
    if ('notice' in dest) out.notices.push(dest.notice);
    else if (!parts) {
      out.notices.push(notice(c.kind, c.name, 'PARSE_PROBLEM', 'The source file has no content.'));
    } else if (restricted) out.notices.push(restricted);
    else out.items.push(fileItem(c.kind, c.name, dest.path, utf8(`${parts.body.trim()}\n`)));
  }
  return out;
};

const skillDirectory: Transform = (components, ctx) => {
  const out = empty();
  const skillRoots = components.map((c) => c.path.slice(0, c.path.lastIndexOf('/') + 1));
  for (const c of components) {
    const dest = destination(c, ctx);
    if ('notice' in dest) {
      out.notices.push(dest.notice);
      continue;
    }
    const root = c.path.slice(0, c.path.lastIndexOf('/') + 1);
    // A skill at the repository root is its SKILL.md alone, never the whole repository.
    const paths =
      root === ''
        ? [c.path]
        : [...ctx.source.tree.keys()].filter(
            (p) =>
              p.startsWith(root) &&
              !skillRoots.some((other) => other.length > root.length && p.startsWith(other)),
          );
    for (const path of paths.sort()) {
      const bytes = sourceBytes(ctx.source, path);
      if (!bytes) {
        out.notices.push(
          notice(
            c.kind,
            c.name,
            'NOT_CONVERTIBLE',
            `${path.slice(root.length)} was not scanned, so it is not installed.`,
          ),
        );
        continue;
      }
      const relative = path.slice(root.length);
      const target = `${dest.path}${relative}`;
      const problem = destinationProblem(target);
      if (problem) {
        out.notices.push(
          notice(c.kind, c.name, 'UNVERIFIED_DESTINATION', `${relative}: ${problem}.`),
        );
        continue;
      }
      const executable =
        !!ctx.source.tree.get(path)?.executable && EXECUTABLE_DIRECTORY.test(relative);
      out.items.push(fileItem(c.kind, c.name, target, bytes, executable));
    }
  }
  return out;
};

function ruleParts(c: Component, ctx: TransformContext) {
  const raw = readText(ctx.source, c.path);
  if (raw === null) return null;
  return splitFrontmatter(raw, c.path);
}

/** All rules of a harness in one marked block, so removal never touches the user's own text. */
const ruleBlock: Transform = (components, ctx) => {
  const out = empty();
  const path = ctx.entry.path ?? '';
  const sections: string[] = [];
  for (const c of [...components].sort((a, b) => compareCodeUnit(a.name, b.name))) {
    const parts = ruleParts(c, ctx);
    if (!parts) {
      out.notices.push(notice(c.kind, c.name, 'PARSE_PROBLEM', 'The source file has no content.'));
      continue;
    }
    const paths = parts.data?.paths ?? parts.data?.globs;
    const list = Array.isArray(paths)
      ? paths.filter((g): g is string => typeof g === 'string')
      : typeof paths === 'string'
        ? [paths]
        : [];
    if (list.length > 0) {
      out.notices.push(notice(c.kind, c.name, 'NOT_CONVERTIBLE', 'Field not carried over: paths'));
    }
    sections.push(`## ${c.name}\n\n${parts.body.trim()}`);
  }
  if (sections.length > 0 && components[0]) {
    out.items.push(
      blockItem(
        components[0],
        path,
        `${ctx.source.slug}:rules`,
        ctx.entry.comment ?? 'html',
        sections.join('\n\n'),
      ),
    );
  }
  return out;
};

/** Cursor rule: the body plus the frontmatter keys the runtime documents (description, globs, alwaysApply). */
const ruleMdc: Transform = (components, ctx) => {
  const out = empty();
  for (const c of components) {
    const dest = destination(c, ctx);
    const parts = ruleParts(c, ctx);
    if ('notice' in dest) {
      out.notices.push(dest.notice);
      continue;
    }
    if (!parts) {
      out.notices.push(notice(c.kind, c.name, 'PARSE_PROBLEM', 'The source file has no content.'));
      continue;
    }
    const globs = parts.data?.globs ?? parts.data?.paths;
    const list = Array.isArray(globs) ? globs.filter((g) => typeof g === 'string') : [];
    const description =
      typeof parts.data?.description === 'string' ? parts.data.description : (c.description ?? '');
    const front = [
      '---',
      `description: ${JSON.stringify(description)}`,
      ...(list.length > 0 ? [`globs: ${JSON.stringify(list.join(','))}`] : []),
      `alwaysApply: ${list.length === 0}`,
      '---',
      '',
    ].join('\n');
    out.items.push(fileItem(c.kind, c.name, dest.path, utf8(`${front}${parts.body.trim()}\n`)));
  }
  return out;
};

export function tomlString(value: string): string {
  if (!value.includes("'''") && !hasControlChar(value, false) && !value.includes('\u007f')) {
    return `'''\n${value}\n'''`;
  }
  return JSON.stringify(value);
}

const tomlKey = (key: string) => (/^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key));

/** Codex subagent: `name`, `description` and `developer_instructions` are the documented fields. */
const agentToml: Transform = (components, ctx) => {
  const out = empty();
  for (const c of components) {
    const dest = destination(c, ctx);
    const raw = readText(ctx.source, c.path);
    if ('notice' in dest) {
      out.notices.push(dest.notice);
      continue;
    }
    if (raw === null) {
      out.notices.push(notice(c.kind, c.name, 'PARSE_PROBLEM', 'The source file has no content.'));
      continue;
    }
    const restricted = leftOutForRestriction(c, ctx);
    if (restricted) {
      out.notices.push(restricted);
      continue;
    }
    const { data, body } = splitFrontmatter(raw, c.path);
    const description =
      typeof data?.description === 'string' ? data.description : (c.description ?? '');
    const dropped = Object.keys(data ?? {})
      .filter((k) => k !== 'name' && k !== 'description')
      .sort(compareCodeUnit);
    if (ctx.source.local && dropped.length > 0) {
      out.notices.push(
        notice(c.kind, c.name, 'NOT_CONVERTIBLE', `Field not carried over: ${dropped.join(', ')}`),
      );
    }
    const lines = [
      `name = ${JSON.stringify(c.name)}`,
      `description = ${JSON.stringify(description)}`,
      `developer_instructions = ${tomlString(body.trim())}`,
      '',
    ];
    out.items.push(fileItem(c.kind, c.name, dest.path, utf8(lines.join('\n'))));
  }
  return out;
};

// ---- MCP servers ------------------------------------------------------------------------------

const hasInterpolation = (server: McpServer): boolean =>
  [
    server.command,
    server.url,
    ...(server.args ?? []),
    ...Object.values(server.env ?? {}),
    ...Object.values(server.headers ?? {}),
  ].some((v) => typeof v === 'string' && v.includes('${'));

const claudeShape = (s: McpServer): Record<string, unknown> =>
  s.transport === 'stdio'
    ? { command: s.command, ...(s.args ? { args: s.args } : {}), ...(s.env ? { env: s.env } : {}) }
    : { type: s.transport, url: s.url, ...(s.headers ? { headers: s.headers } : {}) };

const opencodeShape = (s: McpServer): Record<string, unknown> | null =>
  s.transport === 'stdio'
    ? {
        type: 'local',
        command: [s.command as string, ...(s.args ?? [])],
        ...(s.env ? { environment: s.env } : {}),
      }
    : s.transport === 'http'
      ? { type: 'remote', url: s.url, ...(s.headers ? { headers: s.headers } : {}) }
      : null;

function codexToml(name: string, s: McpServer): string | null {
  const table = `[mcp_servers.${tomlKey(name)}]`;
  const map = (header: string, values: Record<string, string>) =>
    [`[mcp_servers.${tomlKey(name)}.${header}]`]
      .concat(Object.entries(values).map(([k, v]) => `${tomlKey(k)} = ${JSON.stringify(v)}`))
      .join('\n');
  if (s.transport === 'stdio') {
    const lines = [table, `command = ${JSON.stringify(s.command)}`];
    if (s.args) lines.push(`args = [${s.args.map((a) => JSON.stringify(a)).join(', ')}]`);
    if (s.env) lines.push('', map('env', s.env));
    return lines.join('\n');
  }
  if (s.transport === 'http') {
    const lines = [table, `url = ${JSON.stringify(s.url)}`];
    if (s.headers) lines.push('', map('http_headers', s.headers));
    return lines.join('\n');
  }
  return null;
}

type McpWriter = (
  c: Component,
  prefixed: string,
  server: McpServer,
  ctx: TransformContext,
) => OutputItem | Notice;

function mcpTransform(write: McpWriter, interpolationVerified: boolean): Transform {
  return (components, ctx) => {
    const out = empty();
    for (const c of components) {
      if (!SERVER_NAME.test(c.name)) {
        out.notices.push(notice(c.kind, c.name, 'INVALID_NAME', 'The server name is not usable.'));
        continue;
      }
      const parsed = parseMcpServer(ctx.source, c);
      if ('problem' in parsed) {
        out.notices.push(notice(c.kind, c.name, 'NOT_CONVERTIBLE', parsed.problem));
        continue;
      }
      if (!interpolationVerified && hasInterpolation(parsed.server)) {
        out.notices.push(
          notice(
            c.kind,
            c.name,
            'INTERPOLATION_UNVERIFIED',
            'The server uses ${VAR} expansion, which is not verified for this runtime.',
          ),
        );
        continue;
      }
      const prefixed = ctx.source.local ? c.name : `${ctx.source.slug}-${c.name}`;
      const result = write(c, prefixed, parsed.server, ctx);
      if ('code' in result) out.notices.push(result);
      else out.items.push(result);
    }
    return out;
  };
}

const mcpGate = (prefixed: string, s: McpServer, ctx: TransformContext): Gate | undefined =>
  s.transport === 'stdio'
    ? {
        id: ctx.source.local ? `mcp:${ctx.source.slug}-${prefixed}` : `mcp:${prefixed}`,
        commands: [
          [s.command, ...(s.args ?? [])].join(' '),
          // Names only, never values: shows which variables the process receives.
          ...(s.env && Object.keys(s.env).length > 0
            ? [`env: ${Object.keys(s.env).join(', ')}`]
            : []),
        ],
      }
    : undefined;

const mcpClaudeJson = mcpTransform(
  (c, prefixed, s, ctx) =>
    mergeItem(
      c,
      ctx.entry.path ?? '',
      ctx.entry.key ?? 'mcpServers',
      { [prefixed]: claudeShape(s) },
      mcpGate(prefixed, s, ctx),
    ),
  true,
);

const mcpOpencodeJson = mcpTransform((c, prefixed, s, ctx) => {
  const shape = opencodeShape(s);
  return shape
    ? mergeItem(
        c,
        ctx.entry.path ?? '',
        ctx.entry.key ?? 'mcp',
        { [prefixed]: shape },
        mcpGate(prefixed, s, ctx),
      )
    : notice(c.kind, c.name, 'NOT_CONVERTIBLE', 'An sse server has no verified opencode shape.');
}, false);

const mcpCodexToml = mcpTransform((c, prefixed, s, ctx) => {
  const body = codexToml(prefixed, s);
  return body
    ? blockItem(
        c,
        ctx.entry.path ?? '',
        `${ctx.source.slug}:mcp:${c.name}`,
        'hash',
        body,
        mcpGate(prefixed, s, ctx),
      )
    : notice(c.kind, c.name, 'NOT_CONVERTIBLE', 'An sse server has no verified codex shape.');
}, false);

// MCP shapes: stdio servers always carry {command, args?, env?}; the format decides the remote shape.
const stdioShape = (s: McpServer): Record<string, unknown> => ({
  command: s.command,
  ...(s.args ? { args: s.args } : {}),
  ...(s.env ? { env: s.env } : {}),
});

const plainJsonShape = (s: McpServer): Record<string, unknown> | null =>
  s.transport === 'stdio'
    ? stdioShape(s)
    : s.transport === 'http'
      ? { url: s.url, ...(s.headers ? { headers: s.headers } : {}) }
      : null;

// plainMcp writes {command, args?, env?} for stdio and {url, headers?} for http;
// sse is refused; ${VAR} is verified only when interpolationVerified is true.
const plainMcp = (interpolationVerified: boolean): Transform =>
  mcpTransform((c, prefixed, s, ctx) => {
    const shape = plainJsonShape(s);
    return shape
      ? mergeItem(
          c,
          ctx.entry.path ?? '',
          ctx.entry.key ?? 'mcpServers',
          { [prefixed]: shape },
          mcpGate(prefixed, s, ctx),
        )
      : notice(
          c.kind,
          c.name,
          'NOT_CONVERTIBLE',
          'An sse server has no verified plain-json shape.',
        );
  }, interpolationVerified);

const mcpPlainJson = plainMcp(false);
const mcpPlainJsonEnv = plainMcp(true);

// Remote http/sse -> {url, transport, headers?}; stdio -> stdioShape; ${env:VAR} only for OAuth, so unverified.
const devinJsonShape = (s: McpServer): Record<string, unknown> | null =>
  s.transport === 'stdio'
    ? stdioShape(s)
    : s.transport === 'http' || s.transport === 'sse'
      ? { url: s.url, transport: s.transport, ...(s.headers ? { headers: s.headers } : {}) }
      : null;

const mcpDevinJson = mcpTransform((c, prefixed, s, ctx) => {
  const shape = devinJsonShape(s);
  return shape
    ? mergeItem(
        c,
        ctx.entry.path ?? '',
        ctx.entry.key ?? 'mcpServers',
        { [prefixed]: shape },
        mcpGate(prefixed, s, ctx),
      )
    : notice(c.kind, c.name, 'NOT_CONVERTIBLE', 'Unsupported transport for Devin MCP.');
}, false);

// http -> {httpUrl, headers?}, sse -> {url, headers?}, stdio -> stdioShape.
const qwenJsonShape = (s: McpServer): Record<string, unknown> | null =>
  s.transport === 'stdio'
    ? stdioShape(s)
    : s.transport === 'http'
      ? { httpUrl: s.url, ...(s.headers ? { headers: s.headers } : {}) }
      : s.transport === 'sse'
        ? { url: s.url, ...(s.headers ? { headers: s.headers } : {}) }
        : null;

const mcpQwenJson = mcpTransform((c, prefixed, s, ctx) => {
  const shape = qwenJsonShape(s);
  return shape
    ? mergeItem(
        c,
        ctx.entry.path ?? '',
        ctx.entry.key ?? 'mcpServers',
        { [prefixed]: shape },
        mcpGate(prefixed, s, ctx),
      )
    : notice(c.kind, c.name, 'NOT_CONVERTIBLE', 'Unsupported transport for Qwen MCP.');
}, false);

// {type, ...} entries wrapped as {servers: ...} under the table key; no ${VAR} expansion, so such servers are skipped.
const zcodeEntryShape = (s: McpServer): Record<string, unknown> | null =>
  s.transport === 'stdio'
    ? { type: 'stdio', ...stdioShape(s) }
    : s.transport === 'http' || s.transport === 'sse'
      ? { type: s.transport, url: s.url, ...(s.headers ? { headers: s.headers } : {}) }
      : null;

const mcpZcodeJson = mcpTransform((c, prefixed, s, ctx) => {
  const shape = zcodeEntryShape(s);
  if (!shape) {
    return notice(c.kind, c.name, 'NOT_CONVERTIBLE', 'Unsupported transport for Z Code MCP.');
  }
  return mergeItem(
    c,
    ctx.entry.path ?? '',
    ctx.entry.key ?? 'mcp',
    { servers: { [prefixed]: shape } },
    mcpGate(prefixed, s, ctx),
    2,
  );
}, false);

// command-md: copy the command file frontmatter byte for byte; refuse shell injection, an undefined
// $ARGUMENTS token, and positional params when the runtime does not allow them.
/** The first shell or file injection construct in `text`, or null. Qwen adds `!{` and `@{`. */
function shellInjection(text: string): string | null {
  if (/!`/.test(text)) return '`!`cmd``';
  if (/!\{/.test(text)) return '`!{cmd}`';
  return /@\{/.test(text) ? '`@{file}`' : null;
}

function hasPositionalParams(body: string): string | null {
  const match = body.match(/\$[1-9]/);
  return match ? match[0] : null;
}

const commandMd: Transform = (components, ctx) => {
  const out = empty();
  const argSyntax = ctx.entry.argSyntax ?? { token: null, positional: false };
  for (const c of components) {
    const dest = destination(c, ctx);
    if ('notice' in dest) {
      out.notices.push(dest.notice);
      continue;
    }
    const raw = readText(ctx.source, c.path);
    if (raw === null) {
      out.notices.push(notice(c.kind, c.name, 'PARSE_PROBLEM', 'The source file has no content.'));
      continue;
    }
    const restricted = leftOutForRestriction(c, ctx);
    if (restricted) {
      out.notices.push(restricted);
      continue;
    }
    const parts = splitFrontmatter(raw, c.path);
    let body = parts.body;
    const injection = shellInjection(raw);
    if (injection) {
      out.notices.push(
        notice(
          c.kind,
          c.name,
          'NOT_CONVERTIBLE',
          `Shell injection construct ${injection} is not allowed.`,
        ),
      );
      continue;
    }
    if (body.includes('$ARGUMENTS')) {
      if (argSyntax.token === null) {
        out.notices.push(
          notice(
            c.kind,
            c.name,
            'NOT_CONVERTIBLE',
            '$ARGUMENTS is used but no argument token is defined for this runtime.',
          ),
        );
        continue;
      }
      body = body.replace(/\$ARGUMENTS/g, argSyntax.token);
    }
    if (!argSyntax.positional) {
      const positional = hasPositionalParams(body);
      if (positional) {
        out.notices.push(
          notice(
            c.kind,
            c.name,
            'NOT_CONVERTIBLE',
            `Positional parameter ${positional} is not allowed for this runtime.`,
          ),
        );
        continue;
      }
    }
    const text = argSyntax.token === null ? raw : raw.replace(/\$ARGUMENTS/g, argSyntax.token);
    out.items.push(fileItem(c.kind, c.name, dest.path, utf8(`${text.trim()}\n`)));
  }
  return out;
};

// rule-kiro-steering: one file per rule; frontmatter starts at byte 0. `paths` -> inclusion: fileMatch
// with fileMatchPattern (one string or a YAML list); no usable pattern -> inclusion: always.
const ruleKiroSteering: Transform = (components, ctx) => {
  const out = empty();
  for (const c of components) {
    const dest = destination(c, ctx);
    if ('notice' in dest) {
      out.notices.push(dest.notice);
      continue;
    }
    const raw = readText(ctx.source, c.path);
    if (raw === null) {
      out.notices.push(notice(c.kind, c.name, 'PARSE_PROBLEM', 'The source file has no content.'));
      continue;
    }
    const parts = splitFrontmatter(raw, c.path);
    let fileMatchPattern: string | string[] | undefined;
    const globs = parts.data?.globs ?? parts.data?.paths;
    if (Array.isArray(globs)) {
      const strings = globs.filter((g) => typeof g === 'string');
      if (strings.length === 1) fileMatchPattern = strings[0];
      else if (strings.length > 1) fileMatchPattern = strings;
    } else if (typeof globs === 'string' && globs.length > 0) {
      fileMatchPattern = globs;
    }
    const frontLines = ['---'];
    if (fileMatchPattern) {
      frontLines.push('inclusion: fileMatch');
      if (Array.isArray(fileMatchPattern)) {
        frontLines.push('fileMatchPattern:');
        for (const pattern of fileMatchPattern) {
          frontLines.push(`  - ${JSON.stringify(pattern)}`);
        }
      } else {
        frontLines.push(`fileMatchPattern: ${JSON.stringify(fileMatchPattern)}`);
      }
    } else {
      frontLines.push('inclusion: always');
    }
    frontLines.push('---');
    const frontmatter = frontLines.join('\n');
    const body = parts.body.trim() + '\n';
    out.items.push(fileItem(c.kind, c.name, dest.path, utf8(`${frontmatter}\n${body}`)));
  }
  return out;
};

// ---- hooks ------------------------------------------------------------------------------------

/** Replaces the plugin-root variable with the project path, quoted unless already inside quotes. */
export function relocatePluginRoot(command: string, slug: string): string {
  const base = `$CLAUDE_PROJECT_DIR/.arnesa/hooks/${slug}`;
  let out = '';
  let inQuotes = false;
  for (let i = 0; i < command.length; ) {
    if (command.startsWith(PLUGIN_ROOT, i)) {
      out += inQuotes ? base : `"$CLAUDE_PROJECT_DIR"/.arnesa/hooks/${slug}`;
      i += PLUGIN_ROOT.length;
      continue;
    }
    if (command[i] === '"' && command[i - 1] !== '\\') inQuotes = !inQuotes;
    out += command[i];
    i += 1;
  }
  return out;
}

const REFERENCE = /\$\{CLAUDE_PLUGIN_ROOT\}\/([^\s"'`;|&<>()]+)/g;
const PROJECT_REFERENCE =
  /(?:^|[\s"'=])(?:\$\{?CLAUDE_PROJECT_DIR\}?\/)?(\.claude\/[^\s"'`;|&<>()]+)/g;

function referencedPaths(source: CompileSource, commands: string[]) {
  const copy = new Set<string>();
  const missing: string[] = [];
  const unmovable: string[] = [];
  for (const command of commands) {
    for (const m of command.matchAll(REFERENCE)) {
      const rel = m[1] as string;
      const found = [...source.tree.keys()].filter((p) => p === rel || p.startsWith(`${rel}/`));
      if (found.length === 0) missing.push(rel);
      for (const p of found) copy.add(p);
    }
    for (const m of command.matchAll(PROJECT_REFERENCE)) {
      const rel = m[1] as string;
      if ([...source.tree.keys()].some((p) => p === rel || p.startsWith(`${rel}/`))) {
        unmovable.push(rel);
      }
    }
  }
  return { copy: [...copy].sort(), missing, unmovable };
}

/** Claude-style hooks: one gated merge per component, plugin-root scripts copied under `.arnesa/hooks/<slug>/`. */
const hooksClaudeJson: Transform = (components, ctx) => {
  const out = empty();
  const copied = new Set<string>();
  for (const c of components) {
    const parsed = parseHook(ctx.source, c);
    if ('problem' in parsed) {
      out.notices.push(notice(c.kind, c.name, 'NOT_CONVERTIBLE', parsed.problem));
      continue;
    }
    const { hook } = parsed;
    const commands = hook.handlers.flatMap((h) => (h.command ? [h.command] : []));
    const refs = referencedPaths(ctx.source, commands);
    if (refs.missing.length > 0 || refs.unmovable.length > 0) {
      const which = [...refs.missing, ...refs.unmovable].join(', ');
      out.notices.push(
        notice(
          c.kind,
          c.name,
          'NOT_CONVERTIBLE',
          `It refers to files that cannot be relocated: ${which}.`,
        ),
      );
      continue;
    }
    for (const path of refs.copy) {
      const target = `.arnesa/hooks/${ctx.source.slug}/${path}`;
      const bytes = sourceBytes(ctx.source, path);
      if (!bytes || copied.has(target) || destinationProblem(target)) continue;
      copied.add(target);
      const executable = !!ctx.source.tree.get(path)?.executable && EXECUTABLE_DIRECTORY.test(path);
      out.items.push(fileItem('hook', c.name, target, bytes, executable));
    }
    const entry = JSON.parse(
      relocatePluginRoot(
        JSON.stringify(hook.entry).replaceAll('\\', '\\\\'),
        ctx.source.slug,
      ).replaceAll('\\\\', '\\'),
    ) as Record<string, unknown>;
    const gated = hook.handlers.filter((h) => h.type === 'command' || h.type === 'http');
    const gate: Gate | undefined =
      gated.length > 0
        ? {
            id: `hook:${ctx.source.slug}-${c.name}`,
            commands: gated.map((h) => h.command ?? h.url ?? ''),
          }
        : undefined;
    out.items.push(
      mergeItem(c, ctx.entry.path ?? '', ctx.entry.key ?? 'hooks', { [hook.event]: [entry] }, gate),
    );
  }
  return out;
};

export const TRANSFORMS: Readonly<Record<string, Transform>> = {
  'copy-file': copyFile,
  'body-file': bodyFile,
  'skill-dir': skillDirectory,
  'rule-block': ruleBlock,
  'rule-mdc': ruleMdc,
  'agent-toml': agentToml,
  'mcp-claude-json': mcpClaudeJson,
  'mcp-opencode-json': mcpOpencodeJson,
  'mcp-codex-toml': mcpCodexToml,
  'mcp-plain-json': mcpPlainJson,
  'mcp-plain-json-env': mcpPlainJsonEnv,
  'mcp-devin-json': mcpDevinJson,
  'mcp-qwen-json': mcpQwenJson,
  'mcp-zcode-json': mcpZcodeJson,
  'command-md': commandMd,
  'rule-kiro-steering': ruleKiroSteering,
  'hooks-claude-json': hooksClaudeJson,
};
