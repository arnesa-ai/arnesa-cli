import { EXIT } from '../exit';
import { ApiError } from '../errors';
import { messages } from '../messages';
import { displayDiffLine, redact } from '../mcp/redact';
import { confirm } from '../prompt';
import type { Ctx } from '../types';
import type { CompileResponse } from '../wire';
import { withClientGates } from './launch';
import { newLock, writeLock, type FileRecord, type InstallRecord, type Lock } from './lock';
import { recordInstall } from './machine-record';
import { oneLine } from './card';
import { buildPlan, manifestHashOf, type Plan, type PlanOptions } from './plan';
import { isNewer } from './runtime';
import { commitWrites, diskProblem, newInstallId, responseProblems } from './safe-write';
import { gitignoreWrite } from './gitignore';

export interface ApplyInput {
  /** The compiled answer, from the server, a card or a local compile. It is checked, not trusted. */
  response: CompileResponse;
  /** The lock key of the entry this apply records; `response.harness.slug` must equal it. */
  slug: string;
  /** The version the user asked for, when they asked for one. */
  wanted?: string | undefined;
  /** The lock as read by the caller, or null when the project has none yet. */
  lock: Lock | null;
  delivery?: InstallRecord['delivery'];
  /** Passed to `buildPlan` for the preview and the final plan. */
  planOptions?: PlanOptions | undefined;
  /** False for a local compile: no runtime is asked for its version (default true). */
  checkRuntimeVersion?: boolean;
  /** Replaces the plan's first line. */
  header?: string;
  /** Lines printed after the plan and before the first question, built from the preview plan. */
  afterPlan?: (preview: Plan) => readonly string[];
}

export type ApplyResult = { applied: false } | { applied: true; projectId: string; plan: Plan };

function gatesOf(response: CompileResponse) {
  const gates = new Map<string, { path: string; commands: string[] }>();
  for (const item of response.files) {
    if (!item.gate) continue;
    const known = gates.get(item.gate.id);
    gates.set(item.gate.id, {
      path: item.path,
      commands: [...(known?.commands ?? []), ...item.gate.commands],
    });
  }
  return gates;
}

function planLines(plan: Plan, response: CompileResponse, header?: string): string[] {
  const lines = [
    header ??
      messages.installHeader(response.harness.name, response.harness.version, response.runtime),
  ];
  for (const p of plan.items) {
    const where = oneLine(p.item.path) + (p.item.mode === 'create' ? '' : ` (${p.item.mode})`);
    lines.push(`  ${p.action.padEnd(9)} ${where}${p.note ? `  - ${oneLine(p.note)}` : ''}`);
  }
  // A diff can show a secret the user's own file already holds: a pattern is redacted, and in a JSON
  // file (rewritten whole, so any line of it can appear) the value of a secret-named key is masked.
  for (const file of plan.files) {
    if (file.diff.length > 0)
      lines.push('', ...file.diff.map((l) => displayDiffLine(file.path, l)));
  }
  const gates = gatesOf(response);
  if (gates.size > 0) {
    lines.push('', messages.gatesIntro);
    for (const [id, gate] of gates) {
      lines.push(
        redact(`  ${oneLine(id)}  (${oneLine(gate.path)})`),
        ...gate.commands.map((c) => redact(`      ${oneLine(c)}`)),
      );
    }
  }
  for (const n of response.notices) {
    lines.push(
      `  not installed: ${n.kind}${n.component ? ` ${oneLine(n.component)}` : ''}: ${oneLine(n.message)}`,
    );
  }
  return lines;
}

/**
 * Everything an install does once it has a compile response: checks every part of the answer, shows
 * the plan, asks at two levels, writes all or nothing with backups, and records the lock entry.
 * `install` and `migrate` both end here, so one set of safety rules covers both.
 */
export async function applyInstall(ctx: Ctx, input: ApplyInput): Promise<ApplyResult> {
  const { io } = ctx;
  const { slug, wanted, lock, delivery, planOptions, checkRuntimeVersion = true } = input;
  let { response } = input;

  // The answer is untrusted: it must be the harness asked for, scanned for the hash it names, and
  // every file must pass the path, size and digest checks before anything is shown or written.
  const refuse = (message: string, code: string, details?: unknown) => {
    throw new ApiError(message, EXIT.refused, code, details);
  };
  if (response.harness.slug !== slug) refuse(messages.wrongHarness, 'UNSAFE_RESPONSE');
  if (wanted && wanted !== response.harness.version) {
    refuse(messages.versionUnavailable(wanted, response.harness.version), 'VERSION_UNAVAILABLE');
  }
  if (response.scan.contentHash.toLowerCase() !== response.harness.contentHash.toLowerCase()) {
    refuse(messages.scanMismatch, 'HASH_MISMATCH');
  }
  if (manifestHashOf(response) !== response.manifestHash)
    refuse(messages.manifestMismatch, 'HASH_MISMATCH');
  const problems = [
    ...responseProblems(response.files),
    ...response.files.flatMap((f) => {
      const reason = diskProblem(io.cwd, f.path);
      return reason ? [{ path: f.path, reason }] : [];
    }),
  ];
  if (problems.length > 0) {
    for (const p of problems) io.err(`  refused ${p.path}: ${p.reason}`);
    refuse(messages.unsafeResponse, 'UNSAFE_RESPONSE', { problems });
  }

  if (checkRuntimeVersion && response.verifiedVersion && io.runtimeVersion) {
    const have = await io.runtimeVersion(response.runtime);
    if (have && isNewer(have, response.verifiedVersion)) {
      io.err(messages.newerRuntime(response.runtime, have, response.verifiedVersion));
    }
  }

  // The server's gate labels are not trusted to be complete: the client gates what launches a process.
  response = { ...response, files: withClientGates(response.files) };
  const gates = gatesOf(response);
  const preview = buildPlan(
    io.cwd,
    response.harness,
    response.files,
    'preview',
    new Set(gates.keys()),
    planOptions,
  );
  for (const line of planLines(preview, response, input.header)) io.err(line);
  for (const line of input.afterPlan?.(preview) ?? []) io.err(line);

  if (preview.files.length === 0) return { applied: false };

  // Level 1: the files. Level 2: each command that starts a process, by name.
  if (!ctx.yes) {
    const answer = await confirm(messages.installQuestion, io.isTty);
    if (answer === null)
      throw new ApiError(messages.confirmationRequired, EXIT.confirmation, 'CONFIRMATION_REQUIRED');
    if (!answer) throw new ApiError(messages.notConfirmed, EXIT.confirmation, 'NOT_CONFIRMED');
  }
  const allowed = new Set<string>();
  for (const id of gates.keys()) {
    if (ctx.allow.includes(id)) allowed.add(id);
    else if (io.isTty && (await confirm(messages.allowCommand(id), true))) allowed.add(id);
    else io.err(messages.commandSkipped(id));
  }

  const installId = newInstallId();
  const plan = buildPlan(io.cwd, response.harness, response.files, installId, allowed, planOptions);
  const writes = [
    // Backups can hold a secret the user's own file already had, so git must not pick them up.
    ...[gitignoreWrite(io.cwd)].flatMap((w) => (w ? [w] : [])),
    ...plan.files.flatMap((f) => [
      { path: f.path, bytes: f.final, executable: f.executable },
      // The installed bytes, so `remove` can show what changed since.
      { path: `.arnesa/backups/${installId}/installed/${f.path}`, bytes: f.final },
    ]),
  ];

  const tx = commitWrites(io.cwd, installId, writes);
  let projectId = '';
  try {
    const records: FileRecord[] = plan.files.flatMap((f) =>
      f.records.map(
        (r) =>
          ({
            ...r,
            backup: tx.written().find((w) => w.path === f.path)?.backup ?? null,
          }) as FileRecord,
      ),
    );
    const record: InstallRecord = {
      installId,
      harness: {
        slug,
        name: response.harness.name,
        version: response.harness.version,
        commit: response.harness.commit,
        contentHash: response.harness.contentHash,
        license: response.harness.license,
        sourceUrl: response.harness.sourceUrl,
        author: response.harness.author,
      },
      runtime: response.runtime,
      adapterVersion: response.adapterVersion,
      manifestHash: response.manifestHash,
      ...(delivery ? { delivery } : {}),
      files: records,
      createdDirs: tx.createdDirectories(),
      commands: [...allowed].sort(),
    };
    const next = lock ?? newLock();
    projectId = next.projectId;
    next.installs[slug] = record;
    writeLock(io.cwd, next);
    const saved = recordInstall(projectId, slug, record, io.cwd);
    if (!saved.ok) io.err(messages.machineRecordFailed);
  } catch (error) {
    tx.rollback();
    throw error;
  }
  return { applied: true, projectId, plan };
}
