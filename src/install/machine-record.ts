import { createHash, randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { entryDigest, type InstallRecord } from './lock';
import { readIfExists } from './safe-write';

const MAX_BYTES = 1024 * 1024;
const MAX_BACKUP_BYTES = 16 * 1024 * 1024;
const PROJECT_ID = /^[0-9a-f]{32}$/;

export const MachineRecordSchema = z.strictObject({
  version: z.literal(1),
  installs: z.record(
    z.string(),
    z.strictObject({
      installId: z.string(),
      digest: z.string(),
      backups: z.record(z.string(), z.string().regex(/^[0-9a-f]{64}$/)),
    }),
  ),
});
export type MachineRecord = z.infer<typeof MachineRecordSchema>;

export function stateDir(env = process.env, platform = process.platform, home = homedir()): string {
  const configured = env.ARNESA_STATE_DIR;
  if (configured && isAbsolute(configured)) return configured;
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA;
    if (local) return join(local, 'arnesa');
    return join(home, '.local', 'state', 'arnesa');
  }
  const xdg = env.XDG_STATE_HOME;
  if (xdg) return join(xdg, 'arnesa');
  return join(home, '.local', 'state', 'arnesa');
}

const RECORD_FILE = (projectId: string): string => `installs/${projectId}.json`;

export function readRecord(projectId: string, dir = stateDir()): MachineRecord {
  if (!PROJECT_ID.test(projectId)) return { version: 1, installs: {} };
  const path = join(dir, RECORD_FILE(projectId));
  try {
    const stat = lstatSync(path);
    if (!stat.isFile()) return { version: 1, installs: {} };
    if (stat.size > MAX_BYTES) return { version: 1, installs: {} };
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return MachineRecordSchema.parse(parsed);
  } catch {
    return { version: 1, installs: {} };
  }
}

function writeFileAtomic(path: string, bytes: Uint8Array): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.${randomBytes(4).toString('hex')}.tmp`);
  try {
    writeFileSync(temp, bytes, { mode: 0o600 });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export function recordInstall(
  projectId: string,
  slug: string,
  record: InstallRecord,
  root: string,
  dir = stateDir(),
): { ok: true } | { ok: false; reason: string } {
  if (!PROJECT_ID.test(projectId)) return { ok: false, reason: 'EINVAL' };
  try {
    const backups: Record<string, string> = {};
    for (const f of record.files) {
      if (!f.backup) continue;
      const bytes = readIfExists(root, f.backup, MAX_BACKUP_BYTES);
      if (bytes === null) continue;
      backups[f.backup] = createHash('sha256').update(bytes).digest('hex');
    }
    const existing = readRecord(projectId, dir);
    existing.installs[slug] = { installId: record.installId, digest: entryDigest(record), backups };
    const path = join(dir, RECORD_FILE(projectId));
    writeFileAtomic(path, Buffer.from(JSON.stringify(existing, null, 2), 'utf8'));
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: (error as NodeJS.ErrnoException).code ?? 'EUNKNOWN' };
  }
}

export function forgetInstall(
  projectId: string,
  slug: string,
  dir = stateDir(),
): { ok: true } | { ok: false; reason: string } {
  if (!PROJECT_ID.test(projectId)) return { ok: false, reason: 'EINVAL' };
  try {
    const existing = readRecord(projectId, dir);
    delete existing.installs[slug];
    const path = join(dir, RECORD_FILE(projectId));
    writeFileAtomic(path, Buffer.from(JSON.stringify(existing, null, 2), 'utf8'));
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: (error as NodeJS.ErrnoException).code ?? 'EUNKNOWN' };
  }
}

export function isTrusted(
  projectId: string,
  slug: string,
  record: InstallRecord,
  root: string,
  dir = stateDir(),
): boolean {
  if (!PROJECT_ID.test(projectId)) return false;
  try {
    const existing = readRecord(projectId, dir);
    const entry = Object.hasOwn(existing.installs, slug) ? existing.installs[slug] : undefined;
    if (!entry) return false;
    if (entry.installId !== record.installId) return false;
    if (entry.digest !== entryDigest(record)) return false;
    const distinct = new Set(record.files.map((f) => f.backup).filter((b): b is string => !!b));
    for (const backup of distinct) {
      const bytes = readIfExists(root, backup, MAX_BACKUP_BYTES);
      if (bytes === null) {
        let exists = false;
        try {
          lstatSync(join(root, backup));
          exists = true;
        } catch {
          exists = false;
        }
        if (exists) return false;
        continue;
      }
      const recorded = entry.backups[backup];
      if (recorded === undefined) return false;
      const hash = createHash('sha256').update(bytes).digest('hex');
      if (hash !== recorded) return false;
    }
    return true;
  } catch {
    return false;
  }
}
