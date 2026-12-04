/** Cline layout (runtime-compat.yaml, read 2026-11-22). */
export const cline = {
  runtime: 'cline',
  tier: 2,
  adapterVersion: 1,
  verifiedVersion: '4.1.27',
  checkedOn: '2026-11-22',
  entries: [
    {
      kind: 'rule',
      status: 'verified',
      mode: 'create',
      format: 'copy-file',
      path: '.clinerules/{slug}-{name}.md',
      source: 'https://docs.cline.bot/customization/cline-rules',
      note: 'A file per rule; the `paths` key is the same scoping field.',
    },
    {
      kind: 'skill',
      status: 'verified',
      mode: 'create',
      format: 'skill-dir',
      path: '.cline/skills/{name}/',
      source: 'https://docs.cline.bot/customization/skills',
    },
    {
      kind: 'subagent',
      status: 'unverified',
      source: 'https://docs.cline.bot/customization/cline-rules',
      note: 'The .cline/agents/ format was not read.',
    },
    {
      kind: 'command',
      status: 'unverified',
      source: 'https://docs.cline.bot/customization/cline-rules',
      note: 'The workflows format was not read.',
    },
    {
      kind: 'mcp',
      status: 'absent',
      source: 'https://docs.cline.bot/mcp/configuring-mcp-servers',
      note: 'MCP servers are configured in a global settings file only',
    },
    {
      kind: 'hook',
      status: 'unverified',
      source: 'https://docs.cline.bot/customization/cline-rules',
      note: 'The IDE and CLI differ, so no single hook format was read.',
    },
    {
      kind: 'lsp',
      status: 'unverified',
      note: 'No project-level LSP file is documented.',
    },
  ],
} as const;
