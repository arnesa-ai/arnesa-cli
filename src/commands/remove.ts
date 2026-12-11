import { existsSync, readdirSync, rmdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { EXIT } from '../exit';
import { ApiError } from '../errors';
import { unifiedDiff } from '../install/diff';
import {
  installOf,
  LockError,
  lockText,
  readLock,
  writeLock,
  type FileRecord,
} from '../install/lock';
import { forgetInstall, isTrusted, readRecord, recordInstall } from '../install/machine-record';
import { removeBlock, unmergeJson } from '../install/merge';
import { diskProblem, newInstallId, readIfExists, WriteTransaction } from '../install/safe-write';
import { displayDiffLine } from '../mcp/redact';
import { messages } from '../messages';
import { reportSetup } from './events';
import { confirm } from '../prompt';
import type { Ctx } from '../types';
import { createHash } from 'node:crypto';

const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');

/**
 * `arnesa remove <harness>`: undoes exactly one install from `arnesa.lock`. It always lists every path
 * it will delete, restore or edit, with a diff of each restore, and asks once before writing. A file
 * that no longer matches what the install wrote is also shown as a diff. A JSON file that
 * is no longer plain JSON (a comment was added, say) cannot be undone at all: it is shown in the
 * preview, and after a yes it is left untouched and its lock entry is kept for a later remove.
 */
export async function runRemove(_args: readonly string[], ctx: Ctx): Promise<number> {
  const { io } = ctx;
  const slug = ctx.args[0];
  if (!slug || ctx.args.length > 1) throw new ApiError(messages.removeUsage, EXIT.usage, 'USAGE');

  let lock;
  try {
    lock = readLock(io.cwd);
  } catch (error) {
    if (error instanceof LockError) throw new ApiError(error.message, EXIT.failure, 'LOCK_INVALID');
    throw error;
  }
  const record = installOf(lock, slug);
  if (!lock || !record)
    throw new ApiError(messages.notInstalled(slug), EXIT.failure, 'NOT_INSTALLED');

  const machineTrusted = isTrusted(lock.projectId, slug, record, io.cwd);
  if (!ctx.trustLock && !machineTrusted) {
    throw new ApiError(
      messages.lockNotFromMachine(slug),
      EXIT.refused,
      'LOCK_NOT_FROM_THIS_MACHINE',
    );
  }

  const installedCopy = (path: string) =>
    readIfExists(io.cwd, `.arnesa/backups/${record.installId}/installed/${path}`)?.toString(
      'utf8',
    ) ?? '';
  const textOf = (path: string) => readIfExists(io.cwd, path);

  // Pass 1: find what was edited since the install, without touching anything.
  const edited: { path: string; diff: string[] }[] = [];
  /** Files that are no longer plain JSON: nothing of them can be undone; keys the install added. */
  const stuck = new Map<string, string[]>();
  for (const f of record.files) {
    const now = textOf(f.path);
    if (!now) continue;
    const text = now.toString('utf8');
    let changed = false;
    if (f.mode === 'create') changed = sha256(now) !== f.sha256;
    else if (f.mode === 'block') {
      const probe = removeBlock(text, f.blockId, f.prefix, f.sha256);
      changed = !!probe && !probe.intact;
    } else {
      const probe = unmergeJson(text, f.added, f.createdContainers);
      if (!probe) {
        // The file no longer parses as plain JSON, so the merge cannot be taken back. Treat it
        // like an edited file: show it, and on a yes keep the file and its lock entry.
        stuck.set(
          f.path,
          f.added.map((a) => a.path.join('.')),
        );
        changed = true;
      } else changed = probe.modified.length > 0;
    }
    if (changed && !edited.some((e) => e.path === f.path)) {
      edited.push({
        path: f.path,
        diff: unifiedDiff(installedCopy(f.path), text, lockText(f.path)),
      });
    }
  }
  if (edited.length > 0) {
    io.err(messages.editedIntro);
    for (const e of edited) for (const line of e.diff) io.err(displayDiffLine(e.path, line));
  }

  // Pass 2: plan every change, show it all, ask once. The lock can come from a cloned repository,
  // so what a restore would write is made visible here, whether or not a file was edited.
  const removed: string[] = [];
  const steps: Step[] = [];
  const restored = new Set<string>();
  const virtual = new Map<string, Buffer | null>(); // the tree as the planned steps leave it
  for (const f of [...record.files].reverse()) {
    if (stuck.has(f.path)) continue; // no longer plain JSON: nothing to undo there
    removed.push(f.path);
    const step = planUndo(
      f,
      virtual.has(f.path) ? (virtual.get(f.path) ?? null) : textOf(f.path),
      io.cwd,
      restored,
    );
    if (!step) continue;
    steps.push(step);
    virtual.set(f.path, step.kind === 'delete' ? null : step.bytes);
  }
  const existingDirs = record.createdDirs.filter((dir) => {
    const full = join(io.cwd, dir);
    try {
      return statSync(full).isDirectory();
    } catch {
      return false;
    }
  });
  if (steps.length > 0 || existingDirs.length > 0) {
    io.err(messages.removeHeader(slug));
    const shown = new Set<string>();
    for (const s of steps) {
      const line = `  ${s.kind.padEnd(9)} ${lockText(s.path)}`;
      if (!shown.has(line)) io.err(line);
      shown.add(line);
    }
    for (const dir of existingDirs) {
      const line = `  rmdir     ${lockText(dir)}`;
      if (!shown.has(line)) io.err(line);
      shown.add(line);
    }
    for (const s of steps) {
      if (s.kind === 'restore') {
        for (const line of unifiedDiff(s.before, s.bytes.toString('utf8'), lockText(s.path))) {
          io.err(displayDiffLine(s.path, line));
        }
      }
    }
  }
  if ((steps.length > 0 || edited.length > 0 || existingDirs.length > 0) && !ctx.yes) {
    const answer = await confirm(messages.removeQuestion, io.isTty);
    if (answer === null)
      throw new ApiError(messages.confirmationRequired, EXIT.confirmation, 'CONFIRMATION_REQUIRED');
    if (!answer) throw new ApiError(messages.notConfirmed, EXIT.confirmation, 'NOT_CONFIRMED');
  }

  // Pass 3: undo, all or nothing.
  const tx = new WriteTransaction(io.cwd, newInstallId());
  try {
    for (const s of steps) {
      if (s.kind === 'delete') tx.remove(s.path);
      else tx.write(s.path, s.bytes);
    }
    for (const dir of [...record.createdDirs].reverse()) {
      const full = join(io.cwd, dir);
      // The lock names this directory, so a link on its path is never followed.
      if (diskProblem(io.cwd, `${dir}/x`)) continue; // a probe child: judges the directory itself
      if (existsSync(full) && readdirSync(full).length === 0) rmdirSync(full);
    }
    if (stuck.size > 0) {
      // The install is not fully undone, so the lock keeps the entries of the files that can no
      // longer be undone; a later remove can finish the job once the file is plain JSON again.
      record.files = record.files.filter((f) => stuck.has(f.path));
    } else {
      delete lock.installs[slug];
    }
    writeLock(io.cwd, lock);
    const state = readRecord(lock.projectId);
    if (stuck.size > 0) {
      if (machineTrusted) {
        const saved = recordInstall(lock.projectId, slug, record, io.cwd);
        if (!saved.ok) io.err(messages.machineRecordUpdateFailed);
      }
    } else if (Object.hasOwn(state.installs, slug)) {
      const res = forgetInstall(lock.projectId, slug);
      if (!res.ok) io.err(messages.machineRecordUpdateFailed);
    }
  } catch (error) {
    tx.rollback();
    throw error;
  }

  // A migrated entry is local: no setup event leaves the machine for it.
  if (record.delivery !== 'migrated') {
    await reportSetup(ctx, { kind: 'remove', projectId: lock.projectId, harnessSlug: slug });
  }
  const lines = [messages.removed(slug)];
  for (const [path, keys] of stuck) {
    lines.push(
      `${lockText(path)} was not changed: it is no longer plain JSON, so what the install added could not be ` +
        `taken back. These keys remain in it: ${lockText(keys.join(', '))}. Its lock entry is kept.`,
    );
  }
  ctx.emit(
    {
      removed: stuck.size === 0,
      slug,
      files: [...new Set(removed)],
      ...(stuck.size > 0 ? { kept: [...stuck.keys()] } : {}),
    },
    lines,
  );
  return EXIT.ok;
}

/** One change `remove` will make; `restore` carries the file as it is now, for the diff. */
type Step =
  | { kind: 'delete'; path: string }
  | { kind: 'restore'; path: string; bytes: Buffer; before: string }
  | { kind: 'edit'; path: string; bytes: Buffer };

/** What undoing `f` does to a file whose current content is `current`, or null when nothing. */
function planUndo(
  f: FileRecord,
  current: Buffer | null,
  root: string,
  restored: Set<string>,
): Step | null {
  if (!current) return null;
  const text = current.toString('utf8');

  if (f.mode === 'create') {
    if (!f.backup) return { kind: 'delete', path: f.path };
    if (restored.has(f.path)) return null;
    restored.add(f.path);
    const original = readIfExists(root, f.backup);
    return original ? { kind: 'restore', path: f.path, bytes: original, before: text } : null;
  }

  const next =
    f.mode === 'block'
      ? removeBlock(text, f.blockId, f.prefix, f.sha256)?.text
      : unmergeJson(text, f.added, f.createdContainers)?.text;
  if (next === undefined) return null;
  const empty =
    f.mode === 'block'
      ? next === ''
      : (JSON.parse(next) as object) && Object.keys(JSON.parse(next)).length === 0;
  return f.createdFile && empty
    ? { kind: 'delete', path: f.path }
    : { kind: 'edit', path: f.path, bytes: Buffer.from(next) };
}
