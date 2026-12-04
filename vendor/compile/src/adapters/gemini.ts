/** Gemini CLI layout (runtime-compat.yaml, verified 2026-11-04). */
export const gemini = {
  runtime: 'gemini',
  tier: 2,
  adapterVersion: 1,
  verifiedVersion: '0.64.0',
  checkedOn: '2026-11-04',
  entries: [
    {
      kind: 'rule',
      status: 'verified',
      mode: 'block',
      format: 'rule-block',
      path: 'GEMINI.md',
      comment: 'html',
      source: 'https://geminicli.com/docs/cli/gemini-md/',
    },
    {
      kind: 'skill',
      status: 'verified',
      mode: 'create',
      format: 'skill-dir',
      path: '.gemini/skills/{name}/',
      source: 'https://geminicli.com/docs/cli/skills/',
    },
    {
      kind: 'subagent',
      status: 'verified',
      mode: 'create',
      format: 'copy-file',
      path: '.gemini/agents/{name}.md',
      source: 'https://geminicli.com/docs/core/subagents/',
    },
    {
      kind: 'command',
      status: 'unverified',
      source: 'https://geminicli.com/docs/cli/custom-commands/',
      note: 'The file is .gemini/commands/<name>.toml with a prompt key; the argument syntax was not read, so no prompt is converted.',
    },
    {
      kind: 'mcp',
      status: 'unverified',
      source: 'https://geminicli.com/docs/tools/mcp-server/',
      note: 'Path and key are known (.gemini/settings.json, mcpServers); the entry schema was not read.',
    },
    {
      kind: 'hook',
      status: 'unverified',
      source: 'https://geminicli.com/docs/hooks/reference/',
      note: 'The entry schema was not compared with the Claude one.',
    },
    {
      kind: 'lsp',
      status: 'unverified',
      note: 'No LSP configuration found.',
    },
  ],
} as const;
