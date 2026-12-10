import { readIfExists } from './safe-write';

export const GITIGNORE = '.arnesa/.gitignore';
export const BACKUPS_RULE = '/backups/';

/**
 * The bytes `.arnesa/.gitignore` must hold so git never picks up the backups (they can hold a secret
 * the user's own file already had). Existing lines are kept; only the `/backups/` rule is added when
 * it is missing. Null when the file already has the rule, so nothing is written.
 */
export function gitignoreWrite(root: string): { path: string; bytes: Buffer } | null {
  const existing = readIfExists(root, GITIGNORE)?.toString('utf8') ?? '';
  const nonBlank = existing
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (nonBlank.length === 1 && nonBlank[0] === '*')
    return { path: GITIGNORE, bytes: Buffer.from('/backups/\n') };
  if (existing.split(/\r?\n/).some((line) => line.trim() === BACKUPS_RULE)) return null;
  const separator = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  return { path: GITIGNORE, bytes: Buffer.from(`${existing}${separator}${BACKUPS_RULE}\n`) };
}
