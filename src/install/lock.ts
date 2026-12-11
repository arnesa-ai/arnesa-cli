import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { redact } from '../mcp/redact';
import { oneLine } from './card';
import { AddedSchema } from './merge';
import { destinationProblem } from './paths';
import { readIfExists } from './safe-write';

export const LOCK_FILE = 'arnesa.lock';

const Common = {
  path: z.string(),
  /** The saved original under `.arnesa/backups/<installId>/`, or null when the file did not exist. */
  backup: z.string().nullable(),
  /** The file did not exist before the install, so removing the install may delete it. */
  createdFile: z.boolean(),
};

export const FileRecordSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    ...Common,
    mode: z.literal('create'),
    sha256: z.string(),
    executable: z.boolean(),
  }),
  z.strictObject({
    ...Common,
    mode: z.literal('block'),
    blockId: z.string(),
    /** sha256 of the block text as installed. */
    sha256: z.string(),
    prefix: z.string(),
  }),
  z.strictObject({
    ...Common,
    mode: z.literal('merge-json'),
    key: z.string(),
    added: z.array(AddedSchema),
    createdContainers: z.array(z.array(z.string())),
  }),
]);
export type FileRecord = z.infer<typeof FileRecordSchema>;

export const InstallRecordSchema = z.strictObject({
  installId: z.string(),
  harness: z.strictObject({
    slug: z.string(),
    name: z.string(),
    version: z.string(),
    commit: z.string(),
    contentHash: z.string(),
    license: z.string().nullable(),
    sourceUrl: z.string(),
    author: z.string(),
  }),
  runtime: z.string(),
  adapterVersion: z.number(),
  manifestHash: z.string(),
  /**
   * `author_source` for a card (D67): the files came from the author's repository, not from Arnesa.
   * `migrated` for `arnesa migrate`: the files were compiled from the user's own project files.
   * The lock version stays 1; a client that predates a value refuses the whole file as invalid,
   * which is the safe answer for a lock it cannot fully understand.
   */
  delivery: z.enum(['author_source', 'migrated']).optional(),
  files: z.array(FileRecordSchema),
  /** Directories the install created, in creation order; removal deletes them when empty. */
  createdDirs: z.array(z.string()),
  /** Ids of the commands the user confirmed. */
  commands: z.array(z.string()),
});
export type InstallRecord = z.infer<typeof InstallRecordSchema>;

export const LockSchema = z.strictObject({
  version: z.literal(1),
  /** Random, not derived from a path; names this project in a setup event. */
  projectId: z.string().regex(/^[0-9a-f]{32}$/),
  installs: z.record(z.string(), InstallRecordSchema),
});
export type Lock = z.infer<typeof LockSchema>;

export class LockError extends Error {}

/** The install recorded under `slug`; an own key only, so `constructor` or `__proto__` is never an install. */
export const installOf = (lock: Lock | null, slug: string): InstallRecord | undefined =>
  lock && Object.hasOwn(lock.installs, slug) ? lock.installs[slug] : undefined;

/** The lock is a file in the project, so any text taken from it is hostile: one line, no secrets. */
export const lockText = (value: string): string => redact(oneLine(value));

const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** A path that stays inside the project: relative, no dot segments, no backslash, no NUL, no .git. */
function insideProject(path: string): boolean {
  if (path.length === 0 || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return false;
  if (path.includes('\\') || path.includes('\0')) return false;
  return path
    .split('/')
    .every((s) => s !== '' && s !== '.' && s !== '..' && s.toLowerCase() !== '.git');
}

/** The lock is a file in the project, so a cloned repository can ship a crafted one: trust no path in it. */
export function lockProblem(lock: Lock): string | null {
  for (const [name, install] of Object.entries(lock.installs)) {
    if (!SLUG.test(name) || name !== install.harness.slug) return 'an install has an invalid name';
    if (!/^[0-9a-f]{12}$/.test(install.installId)) return `${name}: bad install id`;
    const backups = `.arnesa/backups/${install.installId}/`;
    for (const file of install.files) {
      // The allow-list of the write path: a crafted lock must not make `remove` read or delete `.env`.
      if (!insideProject(file.path) || destinationProblem(file.path)) {
        return `${name}: unsafe path ${lockText(file.path)}`;
      }
      if (
        file.backup !== null &&
        !(
          file.backup.startsWith(backups) &&
          insideProject(file.backup) &&
          !destinationProblem(file.backup)
        )
      ) {
        return `${name}: unsafe backup path for ${lockText(file.path)}`;
      }
    }
    for (const dir of install.createdDirs) {
      if (!insideProject(dir)) return `${name}: unsafe directory ${lockText(dir)}`;
    }
  }
  return null;
}

export function readLock(root: string): Lock | null {
  try {
    lstatSync(join(root, LOCK_FILE));
  } catch {
    return null;
  }
  try {
    // A link, FIFO or directory in place of the lock is not read: `null` here means it is not a plain file.
    const bytes = readIfExists(root, LOCK_FILE);
    if (!bytes) throw new Error('not a regular file');
    const lock = LockSchema.parse(JSON.parse(bytes.toString('utf8')));
    const problem = lockProblem(lock);
    if (problem) throw new LockError(problem);
    return lock;
  } catch (error) {
    if (error instanceof LockError) {
      throw new LockError(
        `${LOCK_FILE} refused: ${error.message}. Fix or delete it, then try again.`,
      );
    }
    throw new LockError(`${LOCK_FILE} is not a valid lock file. Fix or delete it, then try again.`);
  }
}

export const newLock = (): Lock => ({
  version: 1,
  projectId: randomBytes(16).toString('hex'),
  installs: {},
});

/** Keys sorted, no timestamps: the same installs always give the same bytes. */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, stable(v)]),
    );
  }
  return value;
}

/** SHA-256 hex of an InstallRecord serialised with sorted keys, so key order does not matter. */
export function entryDigest(record: InstallRecord): string {
  return createHash('sha256')
    .update(JSON.stringify(stable(record)))
    .digest('hex');
}

export function writeLock(root: string, lock: Lock): void {
  const path = join(root, LOCK_FILE);
  const temp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(stable(LockSchema.parse(lock)), null, 2)}\n`);
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}
