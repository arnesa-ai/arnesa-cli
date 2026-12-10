import type { Notice, TableEntry } from '../types';
import type { ProjectFiles } from './types';
import { unmappedNarrowing } from '../narrowing';
import { canonicalPathForKind } from './canonical-paths';
import {
  extractSourcePrefixAndSuffix,
  fileText,
  hasArnesaMarker,
  isValidName,
  readFromRules,
} from './shared';

export function readCopyFile(
  entry: TableEntry,
  files: ProjectFiles,
): { files: Map<string, { bytes: Uint8Array; executable?: boolean }>; notices: Notice[] } {
  const result = new Map<string, { bytes: Uint8Array; executable?: boolean }>();
  const notices: Notice[] = [];

  const { prefix: sourcePrefix, suffix: sourceSuffix } = extractSourcePrefixAndSuffix(
    entry.path ?? '',
  );

  for (const [path, file] of files) {
    const noPlaceholder = !(entry.path ?? '').includes('{');
    if (noPlaceholder) {
      if (path !== sourcePrefix) continue;
    } else {
      if (!path.startsWith(sourcePrefix)) continue;
      if (sourceSuffix && !path.endsWith(sourceSuffix)) continue;
    }

    const middle = noPlaceholder
      ? ''
      : path.slice(sourcePrefix.length, sourceSuffix ? -sourceSuffix.length : undefined);
    const stem = (
      noPlaceholder ? (path.split('/').pop() ?? '') : (middle.split('/').pop() ?? '')
    ).replace(/\.(md|txt)$/, '');
    if (!stem && !noPlaceholder) continue;
    const nameStem = stem || (path.split('/').pop() ?? '').replace(/\.(md|txt)$/, '');

    if (!isValidName(nameStem)) {
      notices.push({
        kind: entry.kind,
        component: nameStem,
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
        component: nameStem,
        code: 'NOT_CONVERTIBLE',
        message: 'Source file contains an Arnesa marker and cannot be converted.',
      });
      continue;
    }

    const restricted = unmappedNarrowing(entry, nameStem, text, path);
    if (restricted) {
      notices.push(restricted);
      continue;
    }

    const canonicalPath = canonicalPathForKind(entry.kind, nameStem);
    if (result.has(canonicalPath)) {
      notices.push({
        kind: entry.kind,
        component: nameStem,
        code: 'NOT_CONVERTIBLE',
        message: `Two components write different content to ${canonicalPath}; the first is kept.`,
      });
      continue;
    }

    result.set(canonicalPath, { bytes: file.bytes, executable: file.executable });
  }

  notices.push(...readFromRules(entry, files, result));
  return { files: result, notices };
}
