import { detectComponents } from '@arnesa/phf';
import { canonicalJson, compareCodeUnit, sha256 } from '../safe';
import type { Component, ComponentKind } from '@arnesa/phf';
import type { AdapterTable, Notice } from '../types';
import type { ProjectFiles, Reader, ReadProjectResult } from './types';
import type { TreeEntry } from '@arnesa/phf';
import { readCopyFile } from './read-copy-file';
import { readBodyFile } from './read-body-file';
import { readSkillDir } from './read-skill-dir';
import { readCommandMd } from './read-command-md';
import { readRuleBlock } from './read-rule-block';
import { readRuleMdc } from './read-rule-mdc';
import { readRuleKiroSteering } from './read-rule-kiro-steering';
import { readAgentToml } from './read-agent-toml';
import { readHooksClaudeJson } from './read-hooks-claude-json';
import { readMcpClaudeJson } from './read-mcp-claude-json';
import { readMcpOpencodeJson } from './read-mcp-opencode-json';
import { readMcpCodexToml } from './read-mcp-codex-toml';
import { readMcpPlainJson } from './read-mcp-plain-json';
import { readMcpPlainJsonEnv } from './read-mcp-plain-json-env';
import { readMcpDevinJson } from './read-mcp-devin-json';
import { readMcpQwenJson } from './read-mcp-qwen-json';
import { readMcpZcodeJson } from './read-mcp-zcode-json';
import { isValidName } from './shared';

export const NOT_READABLE_FORMATS: readonly string[] = [];

export const READERS: Record<string, Reader> = {
  'copy-file': readCopyFile,
  'body-file': readBodyFile,
  'skill-dir': readSkillDir,
  'command-md': readCommandMd,
  'rule-block': readRuleBlock,
  'rule-mdc': readRuleMdc,
  'rule-kiro-steering': readRuleKiroSteering,
  'agent-toml': readAgentToml,
  'hooks-claude-json': readHooksClaudeJson,
  'mcp-claude-json': readMcpClaudeJson,
  'mcp-opencode-json': readMcpOpencodeJson,
  'mcp-codex-toml': readMcpCodexToml,
  'mcp-plain-json': readMcpPlainJson,
  'mcp-plain-json-env': readMcpPlainJsonEnv,
  'mcp-devin-json': readMcpDevinJson,
  'mcp-qwen-json': readMcpQwenJson,
  'mcp-zcode-json': readMcpZcodeJson,
};

function computeContentHash(
  tree: Map<string, { bytes: Uint8Array; executable?: boolean }>,
): string {
  const sorted = Array.from(tree.entries()).sort((a, b) => compareCodeUnit(a[0], b[0]));
  const json = canonicalJson(sorted);
  return sha256(json);
}

function toTreeEntry(entry: { bytes: Uint8Array; executable?: boolean }): TreeEntry {
  return {
    bytes: entry.bytes,
    executable: entry.executable ?? false,
  };
}

export function readProject(
  table: AdapterTable,
  files: ProjectFiles,
  options?: {
    secretPatterns?: readonly RegExp[];
    redactTree?: (
      tree: Map<string, { bytes: Uint8Array; executable?: boolean }>,
    ) => Map<string, { bytes: Uint8Array; executable?: boolean }>;
  },
): ReadProjectResult {
  const mergedFiles = new Map<string, { bytes: Uint8Array; executable?: boolean }>();
  const allNotices: Notice[] = [];
  const allComponents: Component[] = [];

  for (const entry of table.entries) {
    if (entry.status !== 'verified') continue;
    if (!entry.format) continue;

    const reader = READERS[entry.format];
    if (!reader) {
      const isNotReadable = NOT_READABLE_FORMATS.includes(entry.format);
      if (!isNotReadable) {
        allNotices.push({
          kind: entry.kind,
          component: null,
          code: 'NOT_CONVERTIBLE',
          message: `Format "${entry.format}" has no reader and is not on the not-readable list.`,
        });
      }
      continue;
    }

    try {
      const result = reader(entry, files, { secretPatterns: options?.secretPatterns ?? [] });
      for (const [path, file] of result.files) {
        if (mergedFiles.has(path)) {
          allNotices.push({
            kind: entry.kind,
            component: null,
            code: 'NOT_CONVERTIBLE',
            message: `Two components write different content to ${path}; the first is kept.`,
          });
        } else {
          mergedFiles.set(path, file);
        }
      }
      allNotices.push(...result.notices);
    } catch {
      allNotices.push({
        kind: entry.kind,
        component: null,
        code: 'PARSE_PROBLEM',
        message: `Reader for ${entry.format} failed for ${entry.path ?? entry.format}`,
      });
    }
  }

  const redactedTree = options?.redactTree ? options.redactTree(mergedFiles) : mergedFiles;
  const contentHash = computeContentHash(redactedTree);

  const treeForDetection = new Map<string, TreeEntry>();
  for (const [path, file] of redactedTree) {
    treeForDetection.set(path, toTreeEntry(file));
  }

  const detection = detectComponents(treeForDetection);
  for (const kind of Object.keys(detection.components) as ComponentKind[]) {
    for (const component of detection.components[kind]) {
      if (!isValidName(component.name)) {
        allNotices.push({
          kind: component.kind,
          component: component.name,
          code: 'INVALID_NAME',
          message: 'The name cannot be used in a path.',
        });
      } else {
        allComponents.push(component);
      }
    }
  }

  return {
    tree: redactedTree,
    components: allComponents,
    notices: allNotices,
    contentHash,
  };
}
