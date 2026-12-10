import type { Notice, TableEntry } from '../types';
import type { ProjectFiles } from './types';
import { splitFrontmatter } from '../normalize';
import { utf8 } from '../safe';
import { canonicalPathForKind } from './canonical-paths';
import {
  canonicalRuleText,
  extractSourcePrefixAndSuffix,
  fileText,
  hasArnesaMarker,
  isValidName,
} from './shared';

export function readRuleKiroSteering(
  entry: TableEntry,
  files: ProjectFiles,
): { files: Map<string, { bytes: Uint8Array; executable?: boolean }>; notices: Notice[] } {
  const result = new Map<string, { bytes: Uint8Array; executable?: boolean }>();
  const notices: Notice[] = [];

  const { prefix: sourcePrefix, suffix: sourceSuffix } = extractSourcePrefixAndSuffix(
    entry.path ?? '',
  );

  for (const [path, file] of files) {
    if (!path.startsWith(sourcePrefix)) continue;
    if (sourceSuffix && !path.endsWith(sourceSuffix)) continue;

    const middle = path.slice(sourcePrefix.length, sourceSuffix ? -sourceSuffix.length : undefined);
    const stem = middle.split('/').pop()?.replace(/\.md$/, '') ?? '';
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

    if (hasArnesaMarker(text)) {
      notices.push({
        kind: entry.kind,
        component: stem,
        code: 'NOT_CONVERTIBLE',
        message: 'Source file contains an Arnesa marker and cannot be converted.',
      });
      continue;
    }

    const parts = splitFrontmatter(text, path);

    const inclusion = parts.data?.inclusion;
    if (inclusion !== undefined && inclusion !== 'always' && inclusion !== 'fileMatch') {
      notices.push({
        kind: entry.kind,
        component: stem,
        code: 'NOT_CONVERTIBLE',
        message: 'Its inclusion mode (manual or auto) has no equivalent in a Claude rule.',
      });
      continue;
    }
    const pattern = parts.data?.fileMatchPattern;
    const list =
      inclusion !== 'fileMatch'
        ? []
        : Array.isArray(pattern)
          ? pattern.filter((g): g is string => typeof g === 'string')
          : typeof pattern === 'string'
            ? [pattern]
            : [];
    const outputText = canonicalRuleText('', list, parts.body);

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

    result.set(canonicalPath, { bytes: utf8(outputText), executable: file.executable });
  }

  return { files: result, notices };
}
