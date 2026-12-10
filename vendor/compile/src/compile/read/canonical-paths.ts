import type { ComponentKind } from '@arnesa/phf';

export function canonicalPathForKind(kind: ComponentKind, name: string): string {
  switch (kind) {
    case 'rule':
      return `rules/${name}.md`;
    case 'skill':
      return `skills/${name}/`;
    case 'subagent':
      return `agents/${name}.md`;
    case 'command':
      return `commands/${name}.md`;
    case 'mcp':
      return '.mcp.json';
    case 'hook':
      return 'hooks/hooks.json';
    case 'lsp':
      return '.lsp.json';
    default:
      return name;
  }
}

export function canonicalPathsForSkill(
  kind: ComponentKind,
  name: string,
  relativePath: string,
): string {
  if (kind !== 'skill') return canonicalPathForKind(kind, name);
  if (relativePath === 'SKILL.md') return `skills/${name}/SKILL.md`;
  return `skills/${name}/${relativePath}`;
}
