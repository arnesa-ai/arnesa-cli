import { Readable } from 'node:stream';
import { readArchive } from '@arnesa/archive';
import YAML from 'yaml';
import type { FetchLike } from './http';
import type { CliIo } from './types';

/** The single host the author-source fetch may talk to (exact match, no suffix, no port). */
export const CODELOAD_HOST = 'codeload.github.com';
/** A descriptor is public metadata only; the server caps it at 64 KB (catalog spec). */
export const MAX_DESCRIPTOR_BYTES = 64 * 1024;
/** Overall wall-clock budget for one archive fetch (spec: 60 seconds). */
export const DEFAULT_OVERALL_BUDGET_MS = 60_000;
/** Idle timeout per chunk (spec: 10 seconds). */
export const DEFAULT_IDLE_TIMEOUT_MS = 10_000;
/** At most three redirects, each re-checked against the host rule (spec). */
export const MAX_REDIRECTS = 3;
/** The archive reader caps raw network bytes at 20 MB; the fetcher mirrors it before buffering. */
export const MAX_RAW_BYTES = 20 * 1024 * 1024;

export const AuthorSourceErrorCodes = [
  'SOURCE_GONE',
  'SOURCE_RATE_LIMITED',
  'SOURCE_TIMEOUT',
  'UNSAFE_RESPONSE',
  'HASH_MISMATCH',
] as const;
export type AuthorSourceErrorCode = (typeof AuthorSourceErrorCodes)[number];

/** A fixed-code failure of the author-source path; the message is a short English reason. */
export class AuthorSourceError extends Error {
  constructor(
    readonly code: AuthorSourceErrorCode,
    message: string,
    /** Seconds GitHub asked to wait, when a rate-limit response says so. */
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
    this.name = 'AuthorSourceError';
  }
}

/** The wait a rate-limit response asks for, from `retry-after` or `x-ratelimit-reset`; null when absent. */
function retryAfterSeconds(headers: Headers): number | null {
  const after = Number(headers.get('retry-after'));
  if (Number.isFinite(after) && after > 0) return Math.ceil(after);
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) {
    const seconds = Math.ceil(reset - Date.now() / 1000);
    if (seconds > 0) return seconds;
  }
  return null;
}

/**
 * The validated descriptor of `GET /api/v1/catalog/{slug}/source` (design D6). It carries no file
 * content: names, the pinned commit, the content hash, the licence as stored, the scan binding, the
 * importer version, the subpath and the excluded paths. `repoOwner`/`repoName` are derived from the
 * canonical `repoUrl`, never trusted as free text.
 */
export interface Descriptor {
  slug: string;
  name: string;
  repoOwner: string;
  repoName: string;
  commit: string;
  contentHash: string;
  versionLabel: string;
  licence: string;
  scanLevel: string;
  importerVersion: string;
  subpath: string;
  excluded: string[];
  status: string;
}

// owner: GitHub allows 1-39 chars, must start alphanumeric, may contain single hyphens.
const REPO_URL_RE =
  /^https:\/\/github\.com\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;
const HASH_RE = /^[0-9a-fA-F]{64}$/;
const IMPORTER_VERSION_RE = /^[0-9]{1,9}$/;
// Control characters, NUL, backslash and bidi/format tricks are never valid in a relative path.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_PATH_CHARS = /[\x00-\x1f\x7f-\x9f\\\u202a-\u202e\u2066-\u2069\u200b-\u200d\ufeff]/;

const DESCRIPTOR_KEYS = new Set([
  'slug',
  'name',
  'author',
  'licenseSpdx',
  'licenseClass',
  'repoUrl',
  'subpath',
  'versionLabel',
  'commit',
  'contentHash',
  'excluded',
  'importerVersion',
  'scan',
]);
const SCAN_KEYS = new Set(['status', 'contentHash', 'scannerVersion', 'completedAt']);

/** A relative, normalised path: no leading `/`, no `..`, `.` or empty segment, no control chars. */
export function isSafeRelPath(p: unknown): p is string {
  if (typeof p !== 'string' || p.length === 0) return false;
  if (p.startsWith('/') || FORBIDDEN_PATH_CHARS.test(p)) return false;
  if (p.length > 200) return false;
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.' || seg === '..') return false;
  }
  return true;
}

/** Validates an already-parsed descriptor object; throws `UNSAFE_RESPONSE` on any failure. */
export function validateDescriptor(raw: unknown): Descriptor {
  const bad = (reason: string) => new AuthorSourceError('UNSAFE_RESPONSE', reason);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('not an object');
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!DESCRIPTOR_KEYS.has(k)) throw bad(`extra field: ${k}`);

  const repoUrl = typeof o.repoUrl === 'string' ? o.repoUrl : '';
  if (!REPO_URL_RE.test(repoUrl)) throw bad('bad repoUrl');
  const commit = typeof o.commit === 'string' ? o.commit : '';
  if (!COMMIT_RE.test(commit)) throw bad('bad commit');
  const contentHash = typeof o.contentHash === 'string' ? o.contentHash : '';
  if (!HASH_RE.test(contentHash)) throw bad('bad contentHash');
  const importerVersion =
    typeof o.importerVersion === 'number' || typeof o.importerVersion === 'string'
      ? String(o.importerVersion)
      : '';
  if (!IMPORTER_VERSION_RE.test(importerVersion)) throw bad('bad importerVersion');

  const subpath = typeof o.subpath === 'string' ? o.subpath : '';
  if (subpath !== '' && !isSafeRelPath(subpath)) throw bad('bad subpath');
  const excludedRaw = o.excluded === undefined || o.excluded === null ? [] : o.excluded;
  if (!Array.isArray(excludedRaw)) throw bad('bad excluded');
  const excluded: string[] = [];
  for (const e of excludedRaw) {
    // The server lists excluded paths as `{ path }` objects or bare strings; only the path is kept.
    const path =
      typeof e === 'object' && e !== null && !Array.isArray(e) ? (e as { path?: unknown }).path : e;
    if (!isSafeRelPath(path)) throw bad('bad excluded path');
    excluded.push(path);
  }

  // The scan binding: a card is installable only when its scan is bound to this very hash.
  const scan = o.scan;
  if (!scan || typeof scan !== 'object' || Array.isArray(scan)) throw bad('no scan');
  const sc = scan as Record<string, unknown>;
  for (const k of Object.keys(sc)) if (!SCAN_KEYS.has(k)) throw bad(`extra scan field: ${k}`);
  if (sc.status !== 'passed' && sc.status !== 'warned') throw bad('bad scan status');
  if (
    typeof sc.contentHash !== 'string' ||
    sc.contentHash.toLowerCase() !== contentHash.toLowerCase()
  ) {
    throw bad('scan is not bound to the content hash');
  }

  // Owner and name come from the validated URL, never from a separate free-text field.
  const parts = repoUrl.slice('https://github.com/'.length).split('/');
  const repoOwner = parts[0] as string;
  const repoName = parts[1] as string;

  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  // The display fields come from the author's repository: bounded and free of control characters
  // here, and sanitised again where they are printed.
  const noControl = new RegExp(
    '[' +
      String.fromCharCode(0) +
      '-' +
      String.fromCharCode(31) +
      String.fromCharCode(127) +
      '-' +
      String.fromCharCode(159) +
      ']',
  );
  if (str(o.name).length > 200 || noControl.test(str(o.name))) throw bad('bad name');
  if (!/^[A-Za-z0-9._+() -]{0,64}$/.test(str(o.licenseSpdx))) throw bad('bad licenseSpdx');
  if (!/^[A-Za-z0-9._+-]{1,64}$/.test(str(o.versionLabel))) throw bad('bad versionLabel');
  return {
    slug: str(o.slug),
    name: str(o.name),
    repoOwner,
    repoName,
    commit,
    contentHash,
    versionLabel: str(o.versionLabel),
    licence: str(o.licenseSpdx),
    scanLevel: sc.status,
    importerVersion,
    subpath,
    excluded,
    // The server answers an unavailable card with an error code, so a descriptor is always `ok`.
    status: 'ok',
  };
}

/** Parses the descriptor JSON text, enforcing the 64 KB size bound before JSON.parse. */
export function parseDescriptor(text: string): Descriptor {
  if (Buffer.byteLength(text, 'utf8') > MAX_DESCRIPTOR_BYTES) {
    throw new AuthorSourceError('UNSAFE_RESPONSE', 'descriptor too large');
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new AuthorSourceError('UNSAFE_RESPONSE', 'bad json');
  }
  return validateDescriptor(json);
}

/**
 * Prints the API origin before the notice when it is not the build-time default (design D6): the
 * descriptor is unsigned, so a non-default `--api`/`ARNESA_API_URL` must be visible. Returns `null`
 * when the origin is the default (or no default is known).
 */
export function originNotice(origin: string, defaultOrigin: string | undefined): string | null {
  if (!defaultOrigin) return null;
  try {
    if (new URL(origin).origin === new URL(defaultOrigin).origin) return null;
  } catch {
    return null;
  }
  return `Using Arnesa API at ${origin} (not the default ${defaultOrigin}).`;
}

/** Builds the codeload archive URL from validated parts only (never raw descriptor text). */
export function buildArchiveUrl(descriptor: Descriptor): string {
  const owner = encodeURIComponent(descriptor.repoOwner);
  const repo = encodeURIComponent(descriptor.repoName);
  return `https://${CODELOAD_HOST}/${owner}/${repo}/tar.gz/${descriptor.commit}`;
}

/** The host rule: https, exact `codeload.github.com`, no port, no userinfo. */
export function isHostAllowed(url: URL): boolean {
  return (
    url.protocol === 'https:' &&
    url.hostname.toLowerCase() === CODELOAD_HOST &&
    url.port === '' &&
    !url.username &&
    !url.password
  );
}

export interface AuthorSourceFetchOptions {
  /** Injected transport (from `io.fetch`); tests pass a network stub. Defaults to `io.fetch`. */
  fetch?: FetchLike;
  /** Which files keep their bytes; defaults to the archive reader's format table. */
  predicate?: (path: string, mode: number) => boolean;
  /** Cap on files kept in memory; defaults to the reader's 500. */
  maxKeptFiles?: number;
  /** Overall wall-clock budget; defaults to 60 s. Never changes the host. */
  overallBudgetMs?: number;
  /** Idle timeout per chunk; defaults to 10 s. */
  idleTimeoutMs?: number;
  /** Redirect cap; defaults to 3. */
  maxRedirects?: number;
}

/** Reads a web body with an overall budget, a per-chunk idle timeout and a raw-byte cap. */
async function readBodyCapped(
  body: ReadableStream<Uint8Array>,
  overallMs: number,
  idleMs: number,
): Promise<Buffer> {
  const reader = body.getReader();
  let overallTimer: NodeJS.Timeout | undefined;
  let idleTimer: NodeJS.Timeout | undefined;
  let idleReject: ((reason: unknown) => void) | undefined;
  const onTimeout = (code: AuthorSourceErrorCode, reason: string) => {
    void reader.cancel().catch(() => {});
    return new AuthorSourceError(code, reason);
  };
  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => idleReject?.(onTimeout('SOURCE_TIMEOUT', 'idle')), idleMs);
  };
  const overall = new Promise<never>((_resolve, reject) => {
    overallTimer = setTimeout(() => reject(onTimeout('SOURCE_TIMEOUT', 'overall')), overallMs);
  });
  const idle = new Promise<never>((_resolve, reject) => {
    idleReject = reject;
    armIdle();
  });
  const pump = (async () => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      armIdle();
      total += value.byteLength;
      if (total > MAX_RAW_BYTES) {
        // Stop the download: an open connection would keep streaming a body we already refused.
        void reader.cancel().catch(() => {});
        throw new AuthorSourceError('UNSAFE_RESPONSE', 'too large');
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  })();
  // A losing race must not surface as an unhandled rejection.
  void overall.catch(() => {});
  void idle.catch(() => {});
  void pump.catch(() => {});
  try {
    return await Promise.race([pump, overall, idle]);
  } finally {
    if (overallTimer) clearTimeout(overallTimer);
    if (idleTimer) clearTimeout(idleTimer);
  }
}

/**
 * Fetches the pinned commit's tar.gz from `codeload.github.com` and reads it into an in-memory tree
 * with the shared hostile-archive reader. Host-locked, token-free (no `Authorization`, no cookie, no
 * token variable is read), bounded (bytes, time, entries) and redirect-checked. The transport is
 * injected through `io.fetch`, so no environment variable can override the host.
 */
export async function fetchAuthorSource(
  descriptor: Descriptor,
  io: CliIo,
  opts?: AuthorSourceFetchOptions,
): Promise<{ tree: Awaited<ReturnType<typeof readArchive>>['tree']; status: number }> {
  const fetchFn: FetchLike = opts?.fetch ?? io.fetch ?? ((u, i) => fetch(u, i));
  const overallMs = opts?.overallBudgetMs ?? DEFAULT_OVERALL_BUDGET_MS;
  const idleMs = opts?.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const maxRedirects = opts?.maxRedirects ?? MAX_REDIRECTS;
  const deadline = Date.now() + overallMs;

  let current = new URL(buildArchiveUrl(descriptor));
  let redirects = 0;
  for (;;) {
    if (!isHostAllowed(current)) throw new AuthorSourceError('UNSAFE_RESPONSE', 'host');
    if (Date.now() > deadline) throw new AuthorSourceError('SOURCE_TIMEOUT', 'overall');

    const controller = new AbortController();
    const fetchTimer = setTimeout(
      () => controller.abort(),
      Math.max(1, Math.min(idleMs, deadline - Date.now())),
    );
    let res: Response;
    try {
      res = await fetchFn(current.toString(), {
        method: 'GET',
        headers: { accept: 'application/x-gzip' },
        signal: controller.signal,
        redirect: 'manual',
      });
    } catch {
      if (controller.signal.aborted) throw new AuthorSourceError('SOURCE_TIMEOUT', 'idle');
      throw new AuthorSourceError('UNSAFE_RESPONSE', 'network');
    } finally {
      clearTimeout(fetchTimer);
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      if (!loc) throw new AuthorSourceError('UNSAFE_RESPONSE', 'redirect without location');
      redirects++;
      if (redirects > maxRedirects)
        throw new AuthorSourceError('UNSAFE_RESPONSE', 'too many redirects');
      let next: URL;
      try {
        next = new URL(loc, current);
      } catch {
        throw new AuthorSourceError('UNSAFE_RESPONSE', 'bad redirect');
      }
      if (!isHostAllowed(next)) throw new AuthorSourceError('UNSAFE_RESPONSE', 'redirect host');
      current = next;
      continue;
    }

    if (res.status === 404 || res.status === 410) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      throw new AuthorSourceError('SOURCE_GONE', 'gone');
    }
    if (res.status === 403 || res.status === 429) {
      const wait = retryAfterSeconds(res.headers);
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      throw new AuthorSourceError('SOURCE_RATE_LIMITED', 'rate limited', wait);
    }
    if (!res.ok) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      throw new AuthorSourceError('UNSAFE_RESPONSE', `status ${res.status}`);
    }
    if (!res.body) throw new AuthorSourceError('UNSAFE_RESPONSE', 'no body');

    const buf = await readBodyCapped(res.body, Math.max(1, deadline - Date.now()), idleMs);
    const stream = Readable.from([buf]);
    try {
      const result = await readArchive(stream, {
        sha: descriptor.commit,
        ...(opts?.predicate ? { predicate: opts.predicate } : {}),
        ...(opts?.maxKeptFiles ? { maxKeptFiles: opts.maxKeptFiles } : {}),
      });
      return { tree: result.tree, status: res.status };
    } catch (error) {
      if (error instanceof AuthorSourceError) throw error;
      // Every hostile-archive and parse failure from the shared reader is a fixed refusal.
      throw new AuthorSourceError('UNSAFE_RESPONSE', 'hostile archive');
    }
  }
}

// ── YAML limits (spec: ≤10 aliases, size cap, no custom tags, no prototype keys) ─────────────────
export const MAX_YAML_BYTES = 64 * 1024;
export const MAX_YAML_ALIASES = 10;
export const MAX_YAML_DEPTH = 100;

/** Counts the deepest flow nesting (`[`/`{`) outside quotes; a cheap guard before parsing. */
function flowDepth(text: string): number {
  let depth = 0;
  let max = 0;
  let quote: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '[' || c === '{') {
      depth++;
      if (depth > max) max = depth;
    } else if (c === ']' || c === '}') depth--;
  }
  return max;
}

function hasForbiddenKey(value: unknown, depth: number): boolean {
  if (depth > MAX_YAML_DEPTH) return true;
  if (Array.isArray(value)) return value.some((v) => hasForbiddenKey(v, depth + 1));
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') return true;
      if (hasForbiddenKey((value as Record<string, unknown>)[key], depth + 1)) return true;
    }
  }
  return false;
}

/**
 * Parses YAML with the spec's hostile-input limits: a document size cap, at most
 * `MAX_YAML_ALIASES` aliases, the core schema, no custom tags, a nesting cap, and no
 * `__proto__`/`constructor`/`prototype` key. Any breach throws `UNSAFE_RESPONSE`.
 */
export function parseYamlBounded(text: string): unknown {
  if (Buffer.byteLength(text, 'utf8') > MAX_YAML_BYTES) {
    throw new AuthorSourceError('UNSAFE_RESPONSE', 'yaml too large');
  }
  if (flowDepth(text) > MAX_YAML_DEPTH) {
    throw new AuthorSourceError('UNSAFE_RESPONSE', 'yaml too deep');
  }
  let doc: ReturnType<typeof YAML.parseDocument>;
  try {
    // `yaml` is exact-pinned (2.9.1); maxAliasCount and customTags:[] are its own limits. The
    // published types leave maxAliasCount out of parseDocument's options even though it is honoured.
    const options = {
      schema: 'core',
      maxAliasCount: MAX_YAML_ALIASES,
      customTags: [],
    } as unknown as Parameters<typeof YAML.parseDocument>[1];
    doc = YAML.parseDocument(text, options);
  } catch {
    throw new AuthorSourceError('UNSAFE_RESPONSE', 'yaml parse error');
  }
  // An unresolved tag (custom tag) or any parse error is a refusal, not a silent drop.
  if (doc.errors.length > 0 || doc.warnings.length > 0) {
    throw new AuthorSourceError('UNSAFE_RESPONSE', 'yaml error or custom tag');
  }
  const parsed = doc.toJS({ maxAliasCount: MAX_YAML_ALIASES });
  if (hasForbiddenKey(parsed, 0))
    throw new AuthorSourceError('UNSAFE_RESPONSE', 'yaml forbidden key');
  return parsed;
}
