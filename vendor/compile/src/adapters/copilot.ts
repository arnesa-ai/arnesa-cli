/** Copilot CLI layout (runtime-compat.yaml, verified 2026-11-04). */
export const copilot = {
  runtime: 'copilot',
  tier: 2,
  adapterVersion: 1,
  verifiedVersion: '1.0.105',
  checkedOn: '2026-11-04',
  entries: [
    {
      kind: 'rule',
      status: 'verified',
      mode: 'block',
      format: 'rule-block',
      path: 'AGENTS.md',
      comment: 'html',
      source:
        'https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions',
    },
    {
      kind: 'skill',
      status: 'verified',
      mode: 'create',
      format: 'skill-dir',
      path: '.github/skills/{name}/',
      source: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills',
    },
    {
      kind: 'subagent',
      status: 'verified',
      mode: 'create',
      format: 'copy-file',
      path: '.github/agents/{name}.agent.md',
      source: 'https://docs.github.com/en/copilot/reference/custom-agents-configuration',
      note: 'The body is capped at 30,000 characters by the runtime.',
    },
    {
      kind: 'command',
      status: 'unverified',
      source: 'https://github.com/github/copilot-cli/issues/618',
      note: 'Prompt files are unsupported per a maintainer comment; skills are the equivalent.',
    },
    {
      kind: 'mcp',
      status: 'unverified',
      source:
        'https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers',
      note: 'Path and key are known (.github/mcp.json, mcpServers); the entry schema was not read.',
    },
    {
      kind: 'hook',
      status: 'unverified',
      source: 'https://docs.github.com/en/copilot/reference/hooks-reference',
      note: 'The entry schema was not compared with the Claude one.',
    },
    {
      kind: 'lsp',
      status: 'unverified',
      source:
        'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/add-lsp-servers',
      note: 'The layout is documented, but the detector keeps no LSP command to compile from.',
    },
  ],
} as const;
