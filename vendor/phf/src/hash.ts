import { createHash } from 'node:crypto';
import type { Tree, LinkRecord } from './types';

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function compareByteOrder(a: string, b: string): number {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.compare(bufB);
}

// eslint-disable-next-line no-control-regex
const FORBIDDEN_PATH_CHARS = /[\r\n\x00-\x1F\x7F-\x9F]/;

/**
 * Computes deterministic content_hash of a normalized tree per Arnesa PHF specification.
 *
 * @param tree Map of path -> TreeEntry
 * @param excluded Set or array of paths or path prefixes to exclude
 * @param links Optional array of LinkRecord (path, target) to include in hash
 * @returns 64-char lowercase hexadecimal SHA-256 string
 */
export function contentHash(
  tree: Tree,
  excluded: Set<string> | string[] = new Set(),
  links?: LinkRecord[],
): string {
  const excludeSet = Array.isArray(excluded) ? new Set(excluded) : excluded;
  const lines: { path: string; line: string }[] = [];

  for (const [rawPath, entry] of tree.entries()) {
    // Path validation
    if (FORBIDDEN_PATH_CHARS.test(rawPath)) {
      throw new Error(`Invalid characters in path: ${JSON.stringify(rawPath)}`);
    }

    const normPath = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');

    // Ignore .git and files within .git/
    if (normPath === '.git' || normPath.startsWith('.git/')) {
      continue;
    }

    // Check exclusion (exact match or path prefix)
    let isExcluded = false;
    for (const exc of excludeSet) {
      const cleanExc = exc.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
      if (normPath === cleanExc || normPath.startsWith(`${cleanExc}/`)) {
        isExcluded = true;
        break;
      }
    }
    if (isExcluded) {
      continue;
    }

    let fileHash: string;
    if (entry.hash) {
      fileHash = entry.hash.toLowerCase();
    } else if (entry.bytes) {
      fileHash = sha256Hex(entry.bytes);
    } else {
      throw new Error(`TreeEntry for ${normPath} has neither hash nor bytes`);
    }

    const mode = entry.executable ? 'x' : 'f';
    const line = `${mode} ${fileHash} ${normPath}\n`;
    lines.push({ path: normPath, line });
  }

  // Sort strictly by byte order of path
  lines.sort((a, b) => compareByteOrder(a.path, b.path));

  // Add link lines after file lines, only when links exist
  if (links && links.length > 0) {
    const linkLines: { path: string; line: string }[] = [];
    for (const link of links) {
      // The line is `l <target>TAB<path>`: a TAB or line break in either part would make it ambiguous.
      for (const part of [link.path, link.target]) {
        if (FORBIDDEN_PATH_CHARS.test(part)) {
          throw new Error(`Invalid characters in link: ${JSON.stringify(part)}`);
        }
      }
      const line = `l ${link.target}\t${link.path}\n`;
      linkLines.push({ path: link.path, line });
    }
    linkLines.sort((a, b) => compareByteOrder(a.path, b.path));
    lines.push(...linkLines);
  }

  const manifestText = lines.map((l) => l.line).join('');
  return sha256Hex(Buffer.from(manifestText, 'utf8'));
}
