/** Antigravity CLI layout (runtime-compat.yaml, verified 2026-11-04). */
export const antigravity = {
  runtime: 'antigravity',
  tier: 2,
  adapterVersion: 1,
  verifiedVersion: '1.5.0',
  checkedOn: '2026-11-04',
  entries: [
    {
      kind: 'rule',
      status: 'verified',
      mode: 'block',
      format: 'rule-block',
      path: 'AGENTS.md',
      comment: 'html',
      source: 'https://antigravity.google/docs/rules/',
      note: 'AGENTS.md at the root is read; a rules/ file without frontmatter is dropped, so a block is used.',
    },
    {
      kind: 'skill',
      status: 'verified',
      mode: 'create',
      format: 'skill-dir',
      path: '.agents/skills/{name}/',
      source: 'https://antigravity.google/docs/skills/',
    },
    {
      kind: 'subagent',
      status: 'verified',
      mode: 'create',
      format: 'copy-file',
      path: '.agents/agents/{name}.md',
      source: 'https://antigravity.google/docs/subagents/',
    },
    {
      kind: 'command',
      status: 'unverified',
      source: 'https://antigravity.google/docs/skills/',
      note: 'No separate command file type; each skill becomes a slash command.',
    },
    {
      kind: 'mcp',
      status: 'unverified',
      source: 'https://antigravity.google/docs/mcp?app=cli',
      note: 'Path and key are known (.agents/mcp_config.json, mcpServers); the entry schema was not read.',
    },
    {
      kind: 'hook',
      status: 'unverified',
      source: 'https://antigravity.google/docs/hooks/',
      note: 'The layout is keyed <hookName>.<event>, not the Claude shape; the entry schema was not read.',
    },
    {
      kind: 'lsp',
      status: 'unverified',
      note: 'No LSP configuration found.',
    },
  ],
} as const;
