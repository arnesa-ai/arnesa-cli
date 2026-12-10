import { READERS, adapterFor, compile, readProject, toWire } from '@arnesa/compile';
import { ApiError } from '../errors';
import { EXIT } from '../exit';
import { applyInstall } from '../install/apply';
import { hintFor } from '../install/hints';
import { LockError, readLock } from '../install/lock';
import { SECRET_PATTERNS } from '../mcp/redact';
import { messages } from '../messages';
import { excludeArnesaInstalled } from '../migrate/ownership';
import { readProjectFiles } from '../migrate/read-project';
import {
  buildReport,
  reportLines,
  safeText,
  type MigrationReport,
  type ReportInput,
} from '../migrate/report';
import { detectProfile, runtimesIn, VOCABULARY } from '../profile';
import type { Ctx } from '../types';
import type { CompileResponse } from '../wire';
import type { AdapterTable } from '@arnesa/compile';

const RUNTIMES: readonly string[] = VOCABULARY.runtimes.filter((id) => id !== 'unknown');

const refusal = (message: string, code: string) => new ApiError(message, EXIT.refused, code);
const usage = (message: string) => new ApiError(message, EXIT.usage, 'USAGE');

function hasReadableEntry(table: AdapterTable): boolean {
  return table.entries.some(
    (e) => e.status === 'verified' && e.format !== undefined && Object.hasOwn(READERS, e.format),
  );
}

/** The ids of the command: `--to` is required, `--from` may be left out when one runtime is found here. */
function runtimesOf(ctx: Ctx): { from: string; to: string } {
  const to = ctx.options.to;
  if (ctx.args.length > 0 || !to) throw usage(messages.migrateUsage);
  let from = ctx.options.from;
  if (!from) {
    // No `git ls-files`: migrate starts no process.
    const found = runtimesIn(detectProfile(ctx.io.cwd, { git: false }).agentConfig);
    if (found.length !== 1) throw usage(messages.migrateFromNeeded(found));
    from = found[0] as string;
  }
  for (const id of [from, to]) {
    if (!RUNTIMES.includes(id)) throw usage(messages.migrateUnknownRuntime(safeText(id)));
  }
  if (from === to) throw usage(messages.migrateSameRuntime);
  return { from, to };
}

/**
 * `arnesa migrate --from <id> --to <id>`: reads this project's own configuration for one runtime and
 * writes it for another, on this machine only. No request, no child process, no setup event; the
 * files go through the same plan, confirmation, backup and lock steps as `install`.
 */
export async function runMigrate(
  _args: readonly string[],
  ctx: Ctx,
  options?: { sourceTable?: AdapterTable },
): Promise<number> {
  const { io } = ctx;
  const { from, to } = runtimesOf(ctx);
  const slug = `migrated-${from}-to-${to}`;

  let lock;
  try {
    lock = readLock(io.cwd);
  } catch (error) {
    if (error instanceof LockError) throw new ApiError(error.message, EXIT.failure, 'LOCK_INVALID');
    throw error;
  }
  if (lock?.installs[slug]) throw refusal(messages.migrateAlready(slug), 'ALREADY_INSTALLED');

  const sourceTable = options?.sourceTable ?? adapterFor(from);
  if (!hasReadableEntry(sourceTable))
    throw refusal(messages.migrateNoReadable(from), 'NO_READABLE_SOURCE');

  const read = readProjectFiles(io.cwd, sourceTable);
  if (read.problem) {
    const { code, message } = read.problem;
    throw refusal(
      code === 'PROJECT_IS_HOME'
        ? messages.migrateIsHome
        : messages.migrateTooLarge(safeText(message)),
      code,
    );
  }
  const ownership = excludeArnesaInstalled(io.cwd, read.files, { to });
  const owned = new Map(
    ownership.notices.map((n) => [
      n.slug,
      n.slug.startsWith('migrated-') ? messages.migratedBy(n.slug) : n.message,
    ]),
  );
  const project = readProject(sourceTable, ownership.files, { secretPatterns: SECRET_PATTERNS });

  // What Arnesa installed is not read as the user's own: it is found by reading the unfiltered files too.
  const mine = new Set(project.components.map((c) => `${c.kind}\0${c.name}`));
  const installedComponents =
    ownership.slugs.length === 0
      ? []
      : readProject(sourceTable, read.files, { secretPatterns: SECRET_PATTERNS })
          .components.filter((c) => !mine.has(`${c.kind}\0${c.name}`))
          .map((c) => ({ kind: c.kind, name: c.name }));

  const notices = [...read.notices, ...project.notices];
  if (
    project.components.length === 0 &&
    notices.length === 0 &&
    installedComponents.length === 0 &&
    owned.size === 0
  ) {
    if (read.skipped.length > 0) {
      io.err(messages.migrateSkippedIntro);
      for (const f of read.skipped) io.err(`  ${safeText(f.path)}: ${safeText(f.reason)}`);
    }
    throw refusal(messages.migrateNothingFound(from), 'NO_READABLE_SOURCE');
  }

  // Names stay the user's own (`local`); the lock slug stays in block and gate ids.
  const targetTable = adapterFor(to);
  const sourceUrl = `local:${from}`;
  const compiled = compile(targetTable, {
    slug,
    name: `Configuration migrated from ${from}`,
    sourceUrl,
    commit: 'local',
    spdx: null,
    author: 'local',
    contentHash: project.contentHash,
    tree: project.tree,
    components: project.components,
    local: true,
  });
  if ('error' in compiled) throw refusal(messages.migrateOutputTooLarge, 'TOO_LARGE');

  // The compile notices go to the report, which prints them redacted, so the response carries none.
  const response: CompileResponse = {
    harness: {
      slug,
      name: `Configuration migrated from ${from}`,
      version: 'local',
      commit: 'local',
      contentHash: project.contentHash,
      license: null,
      sourceUrl,
      author: 'local',
    },
    // Never "passed": nothing here was scanned.
    scan: {
      status: 'warned',
      contentHash: project.contentHash,
      scannerVersion: null,
      completedAt: null,
    },
    runtime: compiled.runtime,
    adapterVersion: compiled.adapterVersion,
    verifiedVersion: targetTable.verifiedVersion,
    manifestHash: compiled.manifestHash,
    files: compiled.items.map(toWire),
    notices: [],
  };

  const reportInput: ReportInput = {
    from,
    to,
    slug,
    components: project.components,
    installedComponents,
    notices: [...notices, ...compiled.notices],
    installed: ownership.notices.map((n) => ({
      slug: n.slug,
      message: owned.get(n.slug) ?? n.message,
    })),
    skippedFiles: read.skipped,
  };

  let report!: MigrationReport;
  const applied = await applyInstall(ctx, {
    response,
    slug,
    lock,
    delivery: 'migrated',
    planOptions: { existing: 'keep', sourcePaths: new Set(read.files.keys()) },
    checkRuntimeVersion: false,
    header: messages.migrateHeader(from, to),
    afterPlan: (preview) => {
      report = buildReport(reportInput, preview);
      return reportLines(report);
    },
  });
  if (!applied.applied) {
    ctx.emit({ migrated: false, reason: 'nothing to change', report }, [messages.nothingToChange]);
    return EXIT.ok;
  }

  // Rebuild the report with the final plan (after --allow is known) so gated items count as skipped.
  report = buildReport(reportInput, applied.plan);

  const written = applied.plan.files.map((f) => safeText(f.path));
  const skipped = applied.plan.items
    .filter((p) => p.action === 'skipped' || p.action === 'conflict')
    .map((p) => ({
      path: safeText(p.item.path),
      reason: p.note === null ? null : safeText(p.note),
    }));
  const hint = hintFor(to);
  ctx.emit({ migrated: true, slug, from, to, written, skipped, report, hint }, [
    messages.migrated(written.length, slug),
    ...(skipped.length ? [messages.someSkipped(skipped.length)] : []),
    ...(hint ? [hint] : []),
  ]);
  return EXIT.ok;
}
