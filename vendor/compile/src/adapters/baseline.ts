/**
 * The baseline for every runtime without its own table: the `AGENTS.md` convention and a skills
 * directory. There is no runtime-independent MCP or hook file, so those are listed, never written.
 */
export const baseline = {
  runtime: 'baseline',
  tier: 3,
  adapterVersion: 1,
  verifiedVersion: null,
  checkedOn: '2026-11-04',
  entries: [
    {
      kind: 'rule',
      status: 'verified',
      mode: 'block',
      format: 'rule-block',
      path: 'AGENTS.md',
      comment: 'html',
      source: 'https://learn.chatgpt.com/docs/agent-configuration/agents-md',
      note: 'Read by Codex, OpenCode, Copilot and Antigravity per their documentation.',
    },
    {
      kind: 'skill',
      status: 'verified',
      mode: 'create',
      format: 'skill-dir',
      path: '.agents/skills/{name}/',
      source: 'https://learn.chatgpt.com/docs/build-skills',
    },
    {
      kind: 'mcp',
      status: 'unverified',
      note: 'No runtime-independent MCP file exists.',
    },
    {
      kind: 'hook',
      status: 'unverified',
      note: 'No runtime-independent hook file exists.',
    },
  ],
} as const;
