import type { Notice, TableEntry } from '../types';
import type { ProjectFiles } from './types';
import { splitFrontmatter } from '../normalize';
import { unmappedNarrowing } from '../narrowing';
import { utf8 } from '../safe';
import { canonicalPathForKind } from './canonical-paths';
import { extractSourcePrefixAndSuffix, fileText, hasArnesaMarker, isValidName } from './shared';

function shellInjection(text: string): string | null {
  if (/!`/.test(text)) return '`!`cmd``';
  if (/!\{/.test(text)) return '`!{cmd}`';
  return /@\{/.test(text) ? '`@{file}`' : null;
}

function hasPositionalParams(body: string): string | null {
  const match = body.match(/\$[1-9]/);
  return match ? match[0] : null;
}

export function readCommandMd(
  entry: TableEntry,
  files: ProjectFiles,
): { files: Map<string, { bytes: Uint8Array; executable?: boolean }>; notices: Notice[] } {
  const result = new Map<string, { bytes: Uint8Array; executable?: boolean }>();
  const notices: Notice[] = [];

  const { prefix: sourcePrefix, suffix: sourceSuffix } = extractSourcePrefixAndSuffix(
    entry.path ?? '',
  );
  const argSyntax = entry.argSyntax ?? { token: null, positional: false };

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
    const restricted = unmappedNarrowing(entry, stem, text, path);
    if (restricted) {
      notices.push(restricted);
      continue;
    }
    let body = parts.body;

    const injection = shellInjection(text);
    if (injection) {
      notices.push({
        kind: entry.kind,
        component: stem,
        code: 'NOT_CONVERTIBLE',
        message: `Shell injection construct ${injection} is not allowed.`,
      });
      continue;
    }

    if (argSyntax.token !== null && body.includes(argSyntax.token)) {
      body = body.split(argSyntax.token).join('$ARGUMENTS');
    }

    if (!argSyntax.positional) {
      const positional = hasPositionalParams(body);
      if (positional) {
        notices.push({
          kind: entry.kind,
          component: stem,
          code: 'NOT_CONVERTIBLE',
          message: `Positional parameter ${positional} is not allowed for this runtime.`,
        });
        continue;
      }
    }

    const outputText =
      argSyntax.token === null ? text : text.split(argSyntax.token).join('$ARGUMENTS');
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

    result.set(canonicalPath, {
      bytes: utf8(`${outputText.trim()}\n`),
      executable: file.executable,
    });
  }

  return { files: result, notices };
}
