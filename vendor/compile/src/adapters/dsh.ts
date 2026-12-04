/** DeepSeek Harness layout (runtime-compat.yaml, read 2026-11-22). */
export const dsh = {
  runtime: 'dsh',
  tier: 2,
  adapterVersion: 1,
  verifiedVersion: '0.2.2',
  checkedOn: '2026-11-22',
  entries: [
    {
      kind: 'rule',
      status: 'verified',
      mode: 'block',
      format: 'rule-block',
      path: 'AGENTS.md',
      comment: 'html',
      source: 'https://github.com/deepseek-ai/deepseek-harness',
    },
    {
      kind: 'skill',
      status: 'verified',
      mode: 'create',
      format: 'skill-dir',
      path: '.dsh/skills/{name}/',
      source: 'https://github.com/deepseek-ai/deepseek-harness',
      note: 'Developer preview; the project warns of breaking changes.',
    },
    {
      kind: 'subagent',
      status: 'unverified',
      source: 'https://github.com/deepseek-ai/deepseek-harness',
      note: 'Presets are plugin YAML, so no file format was read.',
    },
    {
      kind: 'command',
      status: 'unverified',
      source: 'https://github.com/deepseek-ai/deepseek-harness',
      note: 'No command file format is documented.',
    },
    {
      kind: 'mcp',
      status: 'absent',
      source: 'https://github.com/deepseek-ai/deepseek-harness',
      note: 'MCP servers are profile overlays under the user-global DSH_HOME',
    },
    {
      kind: 'hook',
      status: 'absent',
      source: 'https://github.com/deepseek-ai/deepseek-harness',
      note: 'hooks are not project-scoped',
    },
    {
      kind: 'lsp',
      status: 'unverified',
      note: 'No project-level LSP file is documented.',
    },
  ],
} as const;
