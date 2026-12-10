import type { Notice, TableEntry } from '../types';
import type { ProjectFiles } from './types';
import { splitFrontmatter } from '../normalize';
import { utf8, compareCodeUnit } from '../safe';
import { canonicalPathForKind } from './canonical-paths';
import {
  extractSourcePrefixAndSuffix,
  fileText,
  hasForgedArnesaMarker,
  isImportOnly,
  isValidName,
  ruleNameFromPath,
  stripArnesaBlocks,
} from './shared';

export function readRuleBlock(
  entry: TableEntry,
  files: ProjectFiles,
): { files: Map<string, { bytes: Uint8Array; executable?: boolean }>; notices: Notice[] } {
  const result = new Map<string, { bytes: Uint8Array; executable?: boolean }>();
  const notices: Notice[] = [];

  const entryPath = entry.path ?? '';
  const isTemplate = entryPath.includes('{');
  const { prefix: sourcePrefix } = extractSourcePrefixAndSuffix(entryPath);
  const allPaths = new Set<string>();

  for (const [path] of files) {
    if (isTemplate ? path.startsWith(sourcePrefix) : path === entryPath) {
      allPaths.add(path);
    }
  }

  const readFromPaths = entry.readFrom ?? [];
  for (const readFromPath of readFromPaths) {
    allPaths.add(readFromPath);
  }

  for (const path of Array.from(allPaths).sort((a, b) => compareCodeUnit(a, b))) {
    const file = files.get(path);
    if (!file?.bytes) continue;

    const text = fileText(files, path);
    if (!text) continue;

    // Check for forged Arnesa markers (invalid/malformed markers)
    if (hasForgedArnesaMarker(text)) {
      notices.push({
        kind: entry.kind,
        component: ruleNameFromPath(path),
        code: 'NOT_CONVERTIBLE',
        message: 'Source file contains a forged Arnesa marker and cannot be converted.',
      });
      continue;
    }

    // Strip valid Arnesa blocks
    const strippedText = stripArnesaBlocks(text);

    if (isImportOnly(strippedText)) {
      notices.push({
        kind: entry.kind,
        component: ruleNameFromPath(path),
        code: 'NOT_CONVERTIBLE',
        message: 'File contains only imports and is skipped.',
      });
      continue;
    }

    const parts = splitFrontmatter(strippedText, path);
    const name = ruleNameFromPath(path);

    if (!isValidName(name)) {
      notices.push({
        kind: entry.kind,
        component: name,
        code: 'INVALID_NAME',
        message: 'The name cannot be used in a path.',
      });
      continue;
    }

    const canonicalPath = canonicalPathForKind(entry.kind, name);
    if (result.has(canonicalPath)) {
      notices.push({
        kind: entry.kind,
        component: name,
        code: 'NOT_CONVERTIBLE',
        message: `Two components write different content to ${canonicalPath}; the first is kept.`,
      });
      continue;
    }

    result.set(canonicalPath, { bytes: utf8(`${parts.body.trim()}\n`), executable: false });
  }

  return { files: result, notices };
}
