export type HarnessFormat =
  | 'claude-plugin'
  | 'claude-project'
  | 'opencode-project'
  | 'agents-dir'
  | 'rules-only'
  | 'skill-collection'
  | 'lsp-config';

export function detectFormatFromPaths(paths: string[]): HarnessFormat {
  const normPaths = paths.map((p) => p.replace(/\\/g, '/'));

  // Priority 1: Claude Code plugin
  if (
    normPaths.some((p) => p === '.claude-plugin/plugin.json' || p.startsWith('.claude-plugin/'))
  ) {
    return 'claude-plugin';
  }

  // Priority 2: Claude Code project
  if (normPaths.some((p) => p.startsWith('.claude/'))) {
    return 'claude-project';
  }

  // Priority 3: OpenCode project
  if (
    normPaths.some(
      (p) => p === 'opencode.json' || p.startsWith('.opencode/') || p.startsWith('.open-code/'),
    )
  ) {
    return 'opencode-project';
  }

  // Priority 4: Agents directory
  if (normPaths.some((p) => p.startsWith('.agents/'))) {
    return 'agents-dir';
  }

  // Priority 5: LSP config only
  if (normPaths.some((p) => p === '.lsp.json' || p === '.github/lsp.json')) {
    const hasOther = normPaths.some(
      (p) =>
        p.endsWith('/SKILL.md') ||
        p === 'SKILL.md' ||
        p === 'AGENTS.md' ||
        p === 'CLAUDE.md' ||
        p === 'GEMINI.md',
    );
    if (!hasOther) {
      return 'lsp-config';
    }
  }

  // Priority 6: Skill collection
  if (normPaths.some((p) => p.endsWith('/SKILL.md') || p === 'SKILL.md')) {
    return 'skill-collection';
  }

  // Priority 7: Rules only
  if (normPaths.some((p) => p === 'AGENTS.md' || p === 'CLAUDE.md' || p === 'GEMINI.md')) {
    return 'rules-only';
  }

  return 'skill-collection';
}
