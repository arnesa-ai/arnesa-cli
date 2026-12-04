import type { CompatItem, CompatLevel, CompatReport, Component } from './types';

export interface CompatRule {
  level: CompatLevel;
  reason?: string;
  canonicalEvent?: string;
}

export const HOOK_CANONICAL_EVENTS: Record<string, { level: CompatLevel; canonical: string }> = {
  pretooluse: { level: 'emulated', canonical: 'tool.pre' },
  posttooluse: { level: 'emulated', canonical: 'tool.post' },
  stop: { level: 'emulated', canonical: 'stop' },
};

export function classifyComponentCompat(c: Component): CompatRule {
  switch (c.kind) {
    case 'rule':
    case 'skill':
    case 'subagent':
    case 'command':
    case 'mcp':
      return { level: 'native' };

    case 'hook': {
      const eventKey = (c.event || '').toLowerCase().replace(/[^a-z]/g, '');
      const match = HOOK_CANONICAL_EVENTS[eventKey];
      if (match) {
        return {
          level: match.level,
          canonicalEvent: match.canonical,
        };
      }
      return {
        level: 'unsupported',
        reason: 'hook_event_unsupported',
        canonicalEvent: c.event,
      };
    }

    case 'lsp':
      return {
        level: 'unsupported',
        reason: 'lsp_config_key_unverified',
      };

    default:
      return { level: 'unsupported', reason: 'unknown_component' };
  }
}

export function buildCompatReport(components: Component[]): CompatReport {
  const items: CompatItem[] = [];
  let native = 0;
  let emulated = 0;
  let unsupported = 0;

  for (const c of components) {
    const classification = classifyComponentCompat(c);
    items.push({
      component: {
        kind: c.kind,
        name: c.name,
        path: c.path,
      },
      level: classification.level,
      reason: classification.reason,
      canonicalEvent: classification.canonicalEvent,
    });

    if (classification.level === 'native') native++;
    else if (classification.level === 'emulated') emulated++;
    else if (classification.level === 'unsupported') unsupported++;
  }

  return {
    items,
    summary: { native, emulated, unsupported },
    has_unsupported: unsupported > 0,
  };
}
