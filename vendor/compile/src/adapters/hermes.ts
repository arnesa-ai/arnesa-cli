/** Hermes Agent layout (runtime-compat.yaml, read 2026-11-22). */
export const hermes = {
  runtime: 'hermes',
  tier: 2,
  adapterVersion: 1,
  verifiedVersion: '0.23.3',
  checkedOn: '2026-11-22',
  entries: [
    {
      kind: 'rule',
      status: 'verified',
      mode: 'block',
      format: 'rule-block',
      path: 'AGENTS.md',
      comment: 'html',
      source: 'https://hermes-agent.nousresearch.com/docs/user-guide/features/context-files',
      note: 'Only one context file wins per directory, so a user `.hermes.md` or `AGENTS.override.md` hides this block; Hermes scans context files for prompt-injection patterns.',
    },
    {
      kind: 'skill',
      status: 'verified',
      mode: 'create',
      format: 'skill-dir',
      path: '.hermes/skills/{name}/',
      source: 'https://hermes-agent.nousresearch.com/docs/user-guide/features/skills',
      note: 'Inert until `hermes skills trust` is run in the repo.',
    },
    {
      kind: 'subagent',
      status: 'absent',
      source: 'https://hermes-agent.nousresearch.com/docs/user-guide/features/delegation',
      note: 'subagents are spawned through delegate_task and configured in the user-global config.yaml',
    },
    {
      kind: 'command',
      status: 'absent',
      source: 'https://hermes-agent.nousresearch.com/docs/user-guide/features/skills',
      note: 'there are no project command files, and installed skills appear as /<name>',
    },
    {
      kind: 'mcp',
      status: 'absent',
      source: 'https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp',
      note: 'mcp_servers live in the user-global ~/.hermes/config.yaml',
    },
    {
      kind: 'hook',
      status: 'absent',
      source: 'https://hermes-agent.nousresearch.com/docs/user-guide/features/hooks',
      note: 'hooks are configured in the user-global config.yaml, gateway files or Python plugins',
    },
    {
      kind: 'lsp',
      status: 'unverified',
      note: 'No project-level LSP file is documented.',
    },
  ],
} as const;
