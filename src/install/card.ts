import { z } from 'zod';
import { IMPORT_MAX_KEPT_FILES } from '@arnesa/archive';
import { adapterFor, compile, toWire } from '@arnesa/compile';
import {
  IMPORTER_VERSION,
  detectComponents,
  reapplyImport,
  type Component,
  type Tree,
} from '@arnesa/phf';
import {
  AuthorSourceError,
  fetchAuthorSource,
  parseDescriptor,
  type Descriptor,
} from '../author-source';
import { EXIT } from '../exit';
import { ApiError } from '../errors';
import type { HttpClient } from '../http';
import { sanitizeForDisplay } from '../mcp/redact';
import { messages } from '../messages';
import type { CliIo } from '../types';
import type { CompileResponse } from '../wire';

/** The importer versions whose hash code this client bundles; `IMPORTER_VERSION` is the newest. */
const SUPPORTED_IMPORTER_VERSIONS: readonly number[] = [IMPORTER_VERSION];

const refuse = (message: string, code: string, exitCode = EXIT.refused): never => {
  throw new ApiError(message, exitCode, code);
};

/** The canonical repository link, built from validated parts. */
export function repoLink(descriptor: Descriptor): string {
  return `https://github.com/${descriptor.repoOwner}/${descriptor.repoName}`;
}

/** The repository link at the pinned commit (and subpath), as the notice shows it. */
export function sourceLink(descriptor: Descriptor): string {
  const subpath = descriptor.subpath ? `/${descriptor.subpath}` : '';
  return `${repoLink(descriptor)}/tree/${descriptor.commit}${subpath}`;
}

/**
 * The descriptor answers a card; every other answer is a server-delivery harness (the caller then
 * keeps the compile path) or a fixed refusal. The body is parsed by the 5.1 validator, so a field
 * this client does not know, a bad URL or a path with `..` ends `UNSAFE_RESPONSE` before any fetch.
 */
export async function fetchDescriptor(http: HttpClient, slug: string): Promise<Descriptor | null> {
  let data: unknown;
  try {
    data = await http.request('GET', `/api/v1/catalog/${encodeURIComponent(slug)}/source`, {
      schema: z.unknown(),
    });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    // A server harness, or a server from before this route existed: the compile path answers both.
    // A paid harness is never a card, so its refusal also belongs to the compile path.
    if (
      error.code === 'NOT_AUTHOR_SOURCE' ||
      error.code === 'HTTP_ERROR' ||
      error.code === 'PAID_HARNESS'
    ) {
      return null;
    }
    if (error.code === 'NOT_INSTALLABLE') refuse(messages.cardNotInstallable, 'NOT_INSTALLABLE');
    if (error.code === 'SOURCE_UNAVAILABLE') refuse(messages.cardUnavailable, 'SOURCE_UNAVAILABLE');
    if (error.code === 'WITHDRAWN') refuse(messages.cardWithdrawn, 'WITHDRAWN');
    throw error;
  }
  try {
    return parseDescriptor(JSON.stringify(data ?? null));
  } catch (error) {
    if (error instanceof AuthorSourceError) refuse(messages.cardUnsafe, 'UNSAFE_RESPONSE');
    throw error;
  }
}

/** `outdated` when the descriptor needs a newer hash code; `unsupported` when it is older than this client verifies. */
function importerProblem(version: string): 'outdated' | 'unsupported' | null {
  const n = Number(version);
  if (SUPPORTED_IMPORTER_VERSIONS.includes(n)) return null;
  return n > IMPORTER_VERSION ? 'outdated' : 'unsupported';
}

/** Maps one fetch failure to its fixed code and human message. */
function fetchFailure(error: AuthorSourceError, descriptor: Descriptor): ApiError {
  switch (error.code) {
    case 'SOURCE_GONE':
      return new ApiError(messages.cardSourceGone(repoLink(descriptor)), EXIT.refused, error.code);
    case 'SOURCE_RATE_LIMITED':
      return new ApiError(
        messages.cardRateLimited(error.retryAfterSeconds),
        EXIT.rateLimited,
        error.code,
      );
    case 'SOURCE_TIMEOUT':
      return new ApiError(messages.cardTimeout, EXIT.refused, error.code);
    case 'HASH_MISMATCH':
      return new ApiError(messages.cardHashMismatch, EXIT.refused, error.code);
    default:
      return new ApiError(messages.cardUnsafe, EXIT.refused, 'UNSAFE_RESPONSE');
  }
}

export interface CardCompile {
  response: CompileResponse;
  descriptor: Descriptor;
  components: readonly Component[];
  tree: Tree;
}

export interface CardOptions {
  /** The slug the user asked for; the descriptor must be for it. */
  slug: string;
  /** The version the user pinned with `@`, when one was given. */
  wanted: string | undefined;
  runtime: string;
  io: CliIo;
}

/**
 * The card branch of `install` (D7): fetch the pinned commit into memory, rebuild the importer's
 * tree and hash, refuse when either differs from the descriptor, then compile with the shared
 * engine. Nothing is written here; the caller runs the existing plan, confirmation and lock.
 */
export async function compileCard(descriptor: Descriptor, opts: CardOptions): Promise<CardCompile> {
  const { slug, wanted, runtime, io } = opts;
  if (descriptor.slug !== slug) refuse(messages.wrongHarness, 'UNSAFE_RESPONSE');
  if (wanted && wanted !== descriptor.versionLabel) {
    refuse(messages.versionUnavailable(wanted, descriptor.versionLabel), 'VERSION_UNAVAILABLE');
  }
  if (descriptor.status === 'unavailable') refuse(messages.cardUnavailable, 'SOURCE_UNAVAILABLE');
  if (descriptor.scanLevel !== 'passed' && descriptor.scanLevel !== 'warned') {
    refuse(messages.cardNotScanned, 'NOT_INSTALLABLE');
  }
  const importer = importerProblem(descriptor.importerVersion);
  if (importer === 'outdated') refuse(messages.cardOutdated, 'CLIENT_OUTDATED');
  if (importer === 'unsupported') refuse(messages.cardUnavailable, 'SOURCE_UNAVAILABLE');

  let raw: Tree;
  try {
    const fetched = await fetchAuthorSource(descriptor, io, {
      // Keep every text file, as the import did: the compile may read a script, a skill note or a
      // markdown file the format table alone would drop. Binaries are still refused by the reader.
      predicate: () => true,
      maxKeptFiles: IMPORT_MAX_KEPT_FILES,
      overallBudgetMs: io.cardFetch?.overallBudgetMs,
      idleTimeoutMs: io.cardFetch?.idleTimeoutMs,
    });
    raw = fetched.tree;
  } catch (error) {
    if (error instanceof AuthorSourceError) throw fetchFailure(error, descriptor);
    throw error;
  }

  // A card of an excluded repository is allowed (the importer would otherwise refuse it), and the
  // stored exclusion list is re-applied exactly, as the server's compile does, so the hash matches.
  const again = (() => {
    try {
      return reapplyImport(raw, {
        repoUrl: repoLink(descriptor),
        commit: descriptor.commit,
        subpath: descriptor.subpath,
        excluded: descriptor.excluded,
        detectExclusions: false,
        allowRefusedRepository: true,
      });
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code === 'VALIDATION_ERROR') refuse(messages.cardNotInstallable, 'NOT_INSTALLABLE');
      return refuse(messages.cardUnsafe, 'UNSAFE_RESPONSE');
    }
  })();
  if (again.contentHash.toLowerCase() !== descriptor.contentHash.toLowerCase()) {
    refuse(messages.cardHashMismatch, 'HASH_MISMATCH');
  }

  const components = detectComponents(again.tree).allComponents;
  const table = adapterFor(runtime);
  const result = compile(table, {
    slug,
    name: descriptor.name,
    sourceUrl: repoLink(descriptor),
    commit: descriptor.commit,
    spdx: descriptor.licence || null,
    author: descriptor.repoOwner,
    contentHash: descriptor.contentHash,
    tree: new Map(
      [...again.tree].map(([path, entry]) => [
        path,
        { bytes: entry.bytes, executable: entry.executable },
      ]),
    ),
    components,
  });
  if ('error' in result) throw new ApiError(messages.cardTooLarge, EXIT.refused, 'TOO_LARGE');

  return {
    descriptor,
    components,
    tree: again.tree,
    response: {
      harness: {
        slug,
        name: descriptor.name,
        version: descriptor.versionLabel,
        commit: descriptor.commit,
        contentHash: descriptor.contentHash,
        license: descriptor.licence || null,
        sourceUrl: repoLink(descriptor),
        author: descriptor.repoOwner,
      },
      scan: {
        status: descriptor.scanLevel === 'warned' ? 'warned' : 'passed',
        contentHash: descriptor.contentHash,
        scannerVersion: null,
        completedAt: null,
      },
      runtime: result.runtime,
      adapterVersion: result.adapterVersion,
      verifiedVersion: table.verifiedVersion,
      manifestHash: result.manifestHash,
      files: result.items.map(toWire),
      notices: result.notices,
    },
  };
}

/**
 * Every value in the notice comes from the author's repository, so none is trusted: escape
 * sequences, control and bidirectional characters are removed and a value stays on its own line,
 * so no value can overwrite or forge the lines of the notice that `--yes` relies on.
 */
export const oneLine = (value: string): string =>
  sanitizeForDisplay(value).replace(/\s+/g, ' ').trim();

/** The notice printed before the plan, in every mode (spec "the notice is shown before the plan"). */
export function cardNotice(card: CardCompile): string[] {
  const { descriptor, components, tree } = card;
  const names = (kind: Component['kind']) =>
    components.filter((c) => c.kind === kind).map((c) => oneLine(c.name));
  const scripts = [...tree.entries()]
    .filter(([, entry]) => entry.executable)
    .map(([path]) => oneLine(path))
    .sort();
  const hooks = names('hook');
  const mcp = names('mcp');
  return [
    messages.cardNoticeIntro,
    messages.cardNoticeLine('harness', oneLine(`${descriptor.name} ${descriptor.versionLabel}`)),
    messages.cardNoticeLine('author', oneLine(descriptor.repoOwner)),
    messages.cardNoticeLine('licence', oneLine(descriptor.licence) || messages.noLicence),
    messages.cardNoticeLine('source', oneLine(sourceLink(descriptor))),
    messages.cardNoticeLine('scan', descriptor.scanLevel),
    messages.cardNoticeLine('hooks', messages.cardNoticeList(hooks.length, hooks)),
    messages.cardNoticeLine('mcp', messages.cardNoticeList(mcp.length, mcp)),
    messages.cardNoticeLine('scripts', messages.cardNoticeList(scripts.length, scripts)),
  ];
}
