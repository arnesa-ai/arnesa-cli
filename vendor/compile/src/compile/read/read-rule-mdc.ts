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
  splitGlobs,
} from './shared';

export function readRuleMdc(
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
    const stem =
      middle
        .split('/')
        .pop()
        ?.replace(/\.(md|mdc)$/, '') ?? '';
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

    const globs = parts.data?.globs ?? parts.data?.paths;
    const list = Array.isArray(globs)
      ? globs.filter((g): g is string => typeof g === 'string')
      : typeof globs === 'string'
        ? splitGlobs(globs)
        : [];
    const alwaysApply = parts.data?.alwaysApply;
    if (alwaysApply === false && list.length === 0) {
      notices.push({
        kind: entry.kind,
        component: stem,
        code: 'NOT_CONVERTIBLE',
        message: 'Its inclusion mode (manual or auto) has no equivalent in a Claude rule.',
      });
      continue;
    }
    const description = typeof parts.data?.description === 'string' ? parts.data.description : '';
    const outputText = canonicalRuleText(description, list, parts.body);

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
