import { parseJsonSafe, parseYamlFrontmatter } from './parser-utils';
import { sanitizeDescription, sanitizeName, sanitizeText } from './sanitizer';
import { isComponentMarkdownPath } from './component-paths';
import { compareCodeUnit } from './safe';
import type { Component, ComponentKind, HookKind, Tree } from './types';

const MAX_COMPONENTS_PER_KIND = 500;

export function detectComponents(
  tree: Tree,
  excludedPaths: Set<string> = new Set(),
): { components: Record<ComponentKind, Component[]>; allComponents: Component[] } {
  const result: Record<ComponentKind, Component[]> = {
    rule: [],
    skill: [],
    subagent: [],
    command: [],
    hook: [],
    mcp: [],
    lsp: [],
  };

  const claimedPaths = new Set<string>();

  function isExcluded(filePath: string): boolean {
    const clean = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (clean === '.git' || clean.startsWith('.git/')) return true;
    for (const exc of excludedPaths) {
      if (clean === exc || clean.startsWith(`${exc}/`)) return true;
    }
    return false;
  }

  function addComponent(c: Component) {
    if (result[c.kind].length >= MAX_COMPONENTS_PER_KIND) return;
    claimedPaths.add(c.path);
    // Strings from an untrusted file are cleaned and capped before they are kept (spec "names ... sanitised")
    const clean = (v: string, max: number) => sanitizeText(v, max);
    const cleanList = (list: string[] | undefined, max: number) =>
      list
        ?.slice(0, 20)
        .map((v) => clean(v, max))
        .filter((v) => v.length > 0);
    const c2 = { ...c } as Component & Record<string, unknown>;
    if (typeof c2.event === 'string') c2.event = clean(c2.event, 64);
    if (typeof c2.host === 'string') c2.host = clean(c2.host, 253);
    if (Array.isArray(c2.envKeys)) c2.envKeys = cleanList(c2.envKeys, 100);
    if (Array.isArray(c2.languages)) c2.languages = cleanList(c2.languages, 50);
    if (Array.isArray(c2.extensions)) c2.extensions = cleanList(c2.extensions, 50);
    result[c.kind].push(c2 as Component);
  }

  // Helper to read text from TreeEntry
  function getFileText(path: string): string | null {
    const entry = tree.get(path);
    if (!entry || !entry.bytes) return null;
    return new TextDecoder('utf-8', { fatal: false }).decode(entry.bytes);
  }

  // Helper to read bytes from TreeEntry
  function getFileBytes(path: string): Uint8Array | null {
    const entry = tree.get(path);
    return entry?.bytes ?? null;
  }

  const allPaths = Array.from(tree.keys()).sort((a, b) => compareCodeUnit(a, b));

  // 1. SKILLS (**/SKILL.md)
  for (const p of allPaths) {
    if (isExcluded(p)) continue;
    if (p.endsWith('/SKILL.md') || p === 'SKILL.md') {
      const text = getFileText(p);
      let name = '';
      let description: string | undefined;
      let problem = undefined;

      if (text) {
        const { data, problem: pProb } = parseYamlFrontmatter(text, p);
        if (pProb) problem = pProb;
        if (data?.name && typeof data.name === 'string') {
          name = data.name;
        }
        if (data?.description && typeof data.description === 'string') {
          description = data.description;
        }
      }

      if (!name) {
        // Fallback to directory name
        if (p.includes('/')) {
          const parts = p.split('/');
          name = parts[parts.length - 2] ?? 'skill';
        } else {
          name = 'skill';
        }
      }

      addComponent({
        kind: 'skill',
        name: sanitizeName(name),
        path: p,
        description: sanitizeDescription(description),
        parseProblem: problem,
      });
    }
  }

  // 2. SUBAGENTS (.claude/agents/*.md, .opencode/agents/*.md, .agents/agents/*.md, **/agents/*.md)
  for (const p of allPaths) {
    if (isExcluded(p) || claimedPaths.has(p)) continue;
    if (isComponentMarkdownPath(p) && (p.includes('/agents/') || p.startsWith('agents/'))) {
      const text = getFileText(p);
      let name = '';
      let description: string | undefined;
      let problem = undefined;

      if (text) {
        const { data, problem: pProb } = parseYamlFrontmatter(text, p);
        if (pProb) problem = pProb;
        if (data?.name && typeof data.name === 'string') {
          name = data.name;
        }
        if (data?.description && typeof data.description === 'string') {
          description = data.description;
        }
      }

      if (!name) {
        const parts = p.split('/');
        const fileName = parts[parts.length - 1]!;
        name = fileName.replace(/\.md$/i, '');
      }

      addComponent({
        kind: 'subagent',
        name: sanitizeName(name),
        path: p,
        description: sanitizeDescription(description),
        parseProblem: problem,
      });
    }
  }

  // 3. COMMANDS (.claude/commands/*.md, .opencode/commands/*.md, **/commands/*.md)
  for (const p of allPaths) {
    if (isExcluded(p) || claimedPaths.has(p)) continue;
    if (isComponentMarkdownPath(p) && (p.includes('/commands/') || p.startsWith('commands/'))) {
      const text = getFileText(p);
      let name = '';
      let description: string | undefined;
      let problem = undefined;

      if (text) {
        const { data, problem: pProb } = parseYamlFrontmatter(text, p);
        if (pProb) problem = pProb;
        if (data?.name && typeof data.name === 'string') {
          name = data.name;
        }
        if (data?.description && typeof data.description === 'string') {
          description = data.description;
        }
      }

      if (!name) {
        const parts = p.split('/');
        const fileName = parts[parts.length - 1]!;
        name = fileName.replace(/\.md$/i, '');
      }

      addComponent({
        kind: 'command',
        name: sanitizeName(name),
        path: p,
        description: sanitizeDescription(description),
        parseProblem: problem,
      });
    }
  }

  // 4. RULES (AGENTS.md, CLAUDE.md, GEMINI.md, **/rules/*.md)
  for (const p of allPaths) {
    if (isExcluded(p) || claimedPaths.has(p)) continue;
    const isRootRule = p === 'AGENTS.md' || p === 'CLAUDE.md' || p === 'GEMINI.md';
    const isRuleFile =
      isComponentMarkdownPath(p) && (p.includes('/rules/') || p.startsWith('rules/'));

    if (isRootRule || isRuleFile) {
      const text = getFileText(p);
      let name = '';
      let description: string | undefined;
      let problem = undefined;

      if (text) {
        const { data, problem: pProb } = parseYamlFrontmatter(text, p);
        if (pProb) problem = pProb;
        if (data?.name && typeof data.name === 'string') {
          name = data.name;
        }
        if (data?.description && typeof data.description === 'string') {
          description = data.description;
        }
      }

      if (!name) {
        const parts = p.split('/');
        name = parts[parts.length - 1]!.replace(/\.md$/i, '');
      }

      addComponent({
        kind: 'rule',
        name: sanitizeName(name),
        path: p,
        description: sanitizeDescription(description),
        parseProblem: problem,
      });
    }
  }

  // 5. HOOKS (hooks/hooks.json, .claude/settings.json, .claude-plugin/hooks/hooks.json, plugin.json)
  for (const p of allPaths) {
    if (isExcluded(p)) continue;
    const isHooksFile =
      p === 'hooks/hooks.json' ||
      p === '.claude-plugin/hooks/hooks.json' ||
      p.endsWith('/hooks/hooks.json');
    const isSettingsFile = p === '.claude/settings.json' || p.endsWith('/.claude/settings.json');

    if (isHooksFile || isSettingsFile) {
      const bytes = getFileBytes(p);
      if (bytes) {
        const { data, problem } = parseJsonSafe(bytes, p);
        if (problem) {
          addComponent({
            kind: 'hook',
            name: sanitizeName(p),
            path: p,
            parseProblem: problem,
          });
          continue;
        }

        const rawHooks = isSettingsFile ? data?.hooks : data;
        if (Array.isArray(rawHooks)) {
          for (let i = 0; i < rawHooks.length; i++) {
            const h = rawHooks[i];
            const event = typeof h?.event === 'string' ? h.event : 'hook';
            const kind: HookKind = h?.kind === 'prompt' || h?.kind === 'http' ? h.kind : 'command';
            addComponent({
              kind: 'hook',
              name: sanitizeName(`${event}-${i + 1}`),
              path: p,
              event,
              hookKind: kind,
            });
          }
        } else if (rawHooks && typeof rawHooks === 'object') {
          // Object keyed by event
          for (const [event, def] of Object.entries(rawHooks)) {
            const list = Array.isArray(def) ? def : [def];
            for (let i = 0; i < list.length; i++) {
              const h = list[i];
              const kind: HookKind =
                h?.kind === 'prompt' || h?.kind === 'http' ? h.kind : 'command';
              addComponent({
                kind: 'hook',
                name: sanitizeName(`${event}-${i + 1}`),
                path: p,
                event,
                hookKind: kind,
              });
            }
          }
        }
      }
    }
  }

  // 6. MCP SERVERS (.mcp.json, opencode.json mcp, plugin.json mcpServers)
  for (const p of allPaths) {
    if (isExcluded(p)) continue;
    const isMcpJson = p === '.mcp.json' || p.endsWith('/.mcp.json');
    const isOpencodeJson = p === 'opencode.json' || p.endsWith('/opencode.json');
    const isPluginJson =
      p === '.claude-plugin/plugin.json' ||
      p === 'plugin.json' ||
      p.endsWith('/.claude-plugin/plugin.json');

    if (isMcpJson || isOpencodeJson || isPluginJson) {
      const bytes = getFileBytes(p);
      if (bytes) {
        const { data, problem } = parseJsonSafe(bytes, p, isOpencodeJson);
        if (problem) {
          addComponent({
            kind: 'mcp',
            name: sanitizeName(p),
            path: p,
            parseProblem: problem,
          });
          continue;
        }

        let mcpObj: Record<string, any> | undefined;
        if (isMcpJson) {
          mcpObj = data?.mcpServers ?? data;
        } else if (isOpencodeJson) {
          mcpObj = data?.mcp ?? data?.mcpServers;
        } else if (isPluginJson) {
          mcpObj = data?.mcpServers;
        }

        if (mcpObj && typeof mcpObj === 'object' && !Array.isArray(mcpObj)) {
          for (const [serverName, config] of Object.entries(mcpObj)) {
            if (serverName === '__proto__') continue;
            const cfg = config;

            let transport: 'stdio' | 'http' | 'sse' = 'stdio';
            let host: string | undefined = undefined;

            if (cfg?.url && typeof cfg.url === 'string') {
              try {
                const u = new URL(cfg.url);
                transport = cfg.transport === 'sse' ? 'sse' : 'http';
                host = u.hostname.toLowerCase();
              } catch {
                transport = 'http';
              }
            } else if (cfg?.transport === 'sse' || cfg?.transport === 'http') {
              transport = cfg.transport;
            }

            // Extract env key names only
            let envKeys: string[] | undefined = undefined;
            if (cfg?.env && typeof cfg.env === 'object' && !Array.isArray(cfg.env)) {
              envKeys = Object.keys(cfg.env).filter((k) => k !== '__proto__');
            }

            addComponent({
              kind: 'mcp',
              name: sanitizeName(serverName),
              path: p,
              transport,
              host,
              envKeys,
            });
          }
        }
      }
    }
  }

  // 7. LSP SERVERS (.lsp.json, .github/lsp.json, plugin.json lspServers)
  for (const p of allPaths) {
    if (isExcluded(p)) continue;
    const isLspJson =
      p === '.lsp.json' ||
      p === '.github/lsp.json' ||
      p.endsWith('/.lsp.json') ||
      p.endsWith('/.github/lsp.json');
    const isPluginJson =
      p === '.claude-plugin/plugin.json' ||
      p === 'plugin.json' ||
      p.endsWith('/.claude-plugin/plugin.json');

    if (isLspJson || isPluginJson) {
      const bytes = getFileBytes(p);
      if (bytes) {
        const { data, problem } = parseJsonSafe(bytes, p);
        if (problem) {
          addComponent({
            kind: 'lsp',
            name: sanitizeName(p),
            path: p,
            parseProblem: problem,
          });
          continue;
        }

        const lspObj = isPluginJson ? data?.lspServers : (data?.lspServers ?? data);
        if (lspObj && typeof lspObj === 'object' && !Array.isArray(lspObj)) {
          for (const [serverName, config] of Object.entries(lspObj as Record<string, any>)) {
            if (serverName === '__proto__') continue;
            const cfg = config;

            const languages = Array.isArray(cfg?.languages)
              ? cfg.languages.filter((l: any) => typeof l === 'string')
              : typeof cfg?.language === 'string'
                ? [cfg.language]
                : [];

            const extensions = Array.isArray(cfg?.extensions)
              ? cfg.extensions.filter((e: any) => typeof e === 'string')
              : typeof cfg?.extension === 'string'
                ? [cfg.extension]
                : [];

            addComponent({
              kind: 'lsp',
              name: sanitizeName(serverName),
              path: p,
              languages,
              extensions,
            });
          }
        }
      }
    }
  }

  const allComponents: Component[] = Object.values(result).flat();

  return { components: result, allComponents };
}
