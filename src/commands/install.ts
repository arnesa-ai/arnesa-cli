import { EXIT } from '../exit';
import { ApiError, type HttpClient } from '../http';
import { applyInstall } from '../install/apply';
import { installOf, LockError, lockText, readLock } from '../install/lock';
import { hintFor } from '../install/hints';
import { messages } from '../messages';
import { detectProfile } from '../profile';
import type { Ctx } from '../types';
import { CompileRequestSchema, CompileResponseSchema, type CompileResponse } from '../wire';
import { originNotice } from '../author-source';
import { DEFAULT_API_URL } from '../build-defaults';
import { cardNotice, compileCard, fetchDescriptor } from '../install/card';
import { credential } from './auth';
import { reportSetup } from './events';

const COMPILE_TIMEOUT_MS = 60_000;

/** The server compile path; `null` means the server answered that this harness is a card. */
async function compileOnServer(
  http: HttpClient,
  ctx: Ctx,
  slug: string,
  runtime: string,
): Promise<CompileResponse | null> {
  try {
    return await http.request('POST', '/api/v1/local/compile', {
      token: await credential(ctx),
      body: { slug, runtime, cliVersion: ctx.io.version },
      schema: CompileResponseSchema,
      timeoutMs: COMPILE_TIMEOUT_MS,
    });
  } catch (error) {
    if (error instanceof ApiError && error.code === 'PAID_HARNESS') {
      const link = studioLink(error.details, http.origin);
      throw new ApiError(
        link ? `${error.message} ${link}` : error.message,
        EXIT.refused,
        error.code,
        error.details,
      );
    }
    if (error instanceof ApiError && error.code === 'AUTHOR_SOURCE_ONLY') return null;
    throw error;
  }
}

/** A link to Studio is printed only when it points at the server the CLI is talking to. */
function studioLink(details: unknown, origin: string): string | null {
  const url = (details as { studioUrl?: unknown } | null)?.studioUrl;
  if (typeof url !== 'string') return null;
  try {
    return new URL(url).origin === origin ? url : null;
  } catch {
    return null;
  }
}

/**
 * `arnesa install <harness>[@version] --runtime <id>`: asks the server for the files, checks every
 * part of the answer, shows the plan, and writes only what the user confirmed, all or nothing.
 */
export async function runInstall(_args: readonly string[], ctx: Ctx): Promise<number> {
  const { io } = ctx;
  const spec = ctx.args[0];
  if (!spec || ctx.args.length > 1) throw new ApiError(messages.installUsage, EXIT.usage, 'USAGE');
  const [slug = '', wanted] = spec.split('@');
  const request = CompileRequestSchema.safeParse({ slug, runtime: 'x' });
  if (!request.success) throw new ApiError(messages.installUsage, EXIT.usage, 'USAGE');

  const runtime = ctx.options.runtime ?? detectProfile(io.cwd, {}).runtime;
  if (runtime === 'unknown') throw new ApiError(messages.runtimeNeeded, EXIT.usage, 'USAGE');

  let lock;
  try {
    lock = readLock(io.cwd);
  } catch (error) {
    if (error instanceof LockError) throw new ApiError(error.message, EXIT.failure, 'LOCK_INVALID');
    throw error;
  }
  const already = installOf(lock, slug);
  if (already)
    throw new ApiError(
      messages.alreadyInstalled(slug, lockText(already.harness.version)),
      EXIT.failure,
      'ALREADY_INSTALLED',
    );

  const http = ctx.client();
  // A card is answered by the descriptor; a server harness (or a server without that route) by
  // compile. `AUTHOR_SOURCE_ONLY` from compile means the harness turned into a card in between.
  let descriptor = await fetchDescriptor(http, slug);
  let response: CompileResponse | null = null;
  if (!descriptor) {
    response = await compileOnServer(http, ctx, slug, runtime);
    if (!response) {
      descriptor = await fetchDescriptor(http, slug);
      if (!descriptor) {
        throw new ApiError(messages.cardNotInstallable, EXIT.refused, 'NOT_INSTALLABLE');
      }
    }
  }
  // The notice is printed before the plan in every mode, `--yes` included (spec, D7).
  let delivery: 'author_source' | undefined;
  if (descriptor) {
    const origin = originNotice(http.origin, DEFAULT_API_URL);
    if (origin) io.err(origin);
    const card = await compileCard(descriptor, { slug, wanted, runtime, io });
    for (const line of cardNotice(card)) io.err(line);
    response = card.response;
    delivery = 'author_source';
  }
  if (!response) throw new ApiError(messages.cardNotInstallable, EXIT.refused, 'NOT_INSTALLABLE');

  const result = await applyInstall(ctx, { response, slug, wanted, lock, delivery });
  if (!result.applied) {
    ctx.emit({ installed: false, reason: 'nothing to change' }, [messages.nothingToChange]);
    return EXIT.ok;
  }
  const { projectId, plan } = result;

  await reportSetup(ctx, {
    kind: 'install',
    projectId,
    harnessSlug: slug,
    versionLabel: response.harness.version,
    runtime: response.runtime,
  });
  const written = plan.files.map((f) => f.path);
  const skipped = plan.items
    .filter((p) => p.action === 'skipped' || p.action === 'conflict')
    .map((p) => ({ path: p.item.path, reason: p.note }));
  const hint = hintFor(response.runtime);
  ctx.emit(
    {
      installed: true,
      slug,
      version: response.harness.version,
      runtime: response.runtime,
      written,
      skipped,
      notices: response.notices,
      hint,
    },
    [
      messages.installed(response.harness.name, written.length),
      ...(skipped.length ? [messages.someSkipped(skipped.length)] : []),
      ...(hint ? [hint] : []),
    ],
  );
  return EXIT.ok;
}
