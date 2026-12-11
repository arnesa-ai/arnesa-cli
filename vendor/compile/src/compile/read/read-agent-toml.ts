import type { Notice, TableEntry } from '../types';
import type { ProjectFiles } from './types';
import { canonicalPathForKind } from './canonical-paths';
import { narrowingKeys } from '../narrowing-fields';
import { utf8 } from '../safe';
import { parseToml } from '../toml';
import {
  fileText,
  extractSourcePrefixAndSuffix,
  isValidName,
  hasForgedArnesaMarker,
  safeKeyName,
} from './shared';

export function readAgentToml(
  entry: TableEntry,
  files: ProjectFiles,
): { files: Map<string, { bytes: Uint8Array; executable?: boolean }>; notices: Notice[] } {
  const result = new Map<string, { bytes: Uint8Array; executable?: boolean }>();
  const notices: Notice[] = [];

  const { prefix: sourcePrefix, suffix: sourceSuffix } = extractSourcePrefixAndSuffix(
    entry.path ?? '',
  );

  for (const path of files.keys()) {
    if (!path.startsWith(sourcePrefix)) continue;
    if (sourceSuffix && !path.endsWith(sourceSuffix)) continue;

    const middle = path.slice(sourcePrefix.length, sourceSuffix ? -sourceSuffix.length : undefined);
    if (middle.includes('/')) continue;

    const stem = middle;
    if (!stem) continue;

    if (!isValidName(stem)) {
      notices.push({
        kind: entry.kind,
        component: stem,
        code: 'INVALID_NAME',
        message: 'The name cannot be used in a path.',
      });
      continue;
    }

    const text = fileText(files, path);
    if (!text) continue;

    if (hasForgedArnesaMarker(text)) {
      notices.push({
        kind: entry.kind,
        component: stem,
        code: 'NOT_CONVERTIBLE',
        message: 'Source file contains a forged Arnesa marker and cannot be converted.',
      });
      continue;
    }

    let tomlData: Record<string, unknown>;
    try {
      tomlData = parseToml(new TextEncoder().encode(text), path);
    } catch {
      notices.push({
        kind: entry.kind,
        component: stem,
        code: 'PARSE_PROBLEM',
        message: `Could not parse TOML file ${path}`,
      });
      continue;
    }

    const narrowing = narrowingKeys(Object.keys(tomlData));
    if (narrowing.length > 0) {
      notices.push({
        kind: entry.kind,
        component: stem,
        code: 'NOT_CONVERTIBLE',
        message: `Narrowing field${narrowing.length > 1 ? 's' : ''}: ${narrowing.join(', ')}`,
      });
      continue;
    }

    const description = typeof tomlData.description === 'string' ? tomlData.description : '';
    const developerInstructions = tomlData.developer_instructions;

    if (typeof developerInstructions !== 'string') {
      notices.push({
        kind: entry.kind,
        component: stem,
        code: 'NOT_CONVERTIBLE',
        message: 'developer_instructions is missing or not a string',
      });
      continue;
    }

    const otherKeys = Object.keys(tomlData).filter(
      (k) => !['name', 'description', 'developer_instructions'].includes(k),
    );
    if (otherKeys.length > 0) {
      otherKeys.sort();
      const displayed = [...new Set(otherKeys.map(safeKeyName))];
      notices.push({
        kind: entry.kind,
        component: stem,
        code: 'NOT_CONVERTIBLE',
        message: `Field not carried over: ${displayed.join(', ')}`,
      });
    }

    const frontmatter = `---\nname: ${stem}\ndescription: ${JSON.stringify(description)}\n---\n`;
    const body = developerInstructions.trim();
    const output = `${frontmatter}${body}\n`;

    const canonicalPath = canonicalPathForKind(entry.kind, stem);
    if (result.has(canonicalPath)) {
      notices.push({
        kind: entry.kind,
        component: stem,
        code: 'NOT_CONVERTIBLE',
        message: `Two components write different content to ${canonicalPath}; the first is kept.`,
      });
      continue;
    }

    result.set(canonicalPath, { bytes: utf8(output), executable: false });
  }

  return { files: result, notices };
}
