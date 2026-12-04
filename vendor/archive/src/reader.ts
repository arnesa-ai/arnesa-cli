import { createHash } from 'node:crypto';
import { createGunzip } from 'node:zlib';
import { Parser } from 'tar';
import type { IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';
import type { Tree } from '@arnesa/phf';
import {
  MAX_RAW_BYTES,
  MAX_DECOMPRESSED_BYTES,
  MAX_ENTRIES,
  MAX_PAX_HEADER_BYTES,
  MAX_FILE_SIZE,
  MAX_LICENSE_FILE_SIZE,
  MAX_KEPT_FILES,
  MAX_TOTAL_KEPT_BYTES,
  MAX_LINK_CHAIN,
  MAX_LINK_FILE_PAIRS,
  TIMEOUT_BUDGET_MS,
  IDLE_TIMEOUT_MS,
  FORBIDDEN_PATH_CHARS,
} from './constants';
import type { FetchTreeOptions, FetchTreeResult, FilePredicate, LinkRecord } from './types';
import { UpstreamError, ValidationError } from './types';

export { UpstreamError, ValidationError };

export function isDefaultFormatFile(normPath: string): boolean {
  return (
    normPath.endsWith('.md') ||
    normPath.endsWith('.json') ||
    normPath.endsWith('.yaml') ||
    normPath.endsWith('.yml') ||
    normPath === '.gitattributes' ||
    normPath.toLowerCase().includes('license') ||
    normPath.toLowerCase().includes('licence') ||
    normPath.toLowerCase().includes('copying')
  );
}

export function isArchive(path: string): boolean {
  return /\.(?:zip|tar|gz|tgz|bz2|tbz2|xz|txz|7z|rar|jar|war|ear|zst)$/i.test(path);
}

export function isKnownBinaryExtension(path: string): boolean {
  return /\.(?:png|jpe?g|gif|ico|webp|bmp|tiff?|pdf|exe|dll|so|dylib|bin|wasm|pyc|pyo|class|o|a|node|iso|dmg|pkg|woff2?|eot|ttf|otf)$/i.test(
    path,
  );
}

/**
 * Resolves a symbolic-link target text against the link's folder using POSIX rules
 * and returns the path relative to the repository root, or `null` when the target
 * is absolute, leaves the analysed tree, or breaks the entry path rule (the target
 * obeys the same rule as entry paths except that `..` segments are allowed before
 * resolution). The result is never read from disk; it only names a path.
 */
export function resolveLinkTarget(baseFolder: string, targetText: string): string | null {
  if (targetText === '' || targetText.startsWith('/') || targetText.startsWith('\\')) return null;
  if (targetText.includes('\\') || FORBIDDEN_PATH_CHARS.test(targetText)) return null;
  // A folder link is often written `../skills/`; entry paths drop the trailing slash the same way.
  const norm = targetText.normalize('NFC').replace(/\/+$/, '');
  if (norm.length === 0 || norm.length > 200) return null;
  for (const seg of norm.split('/')) {
    // Empty (double slash) and `.` segments are refused as for entry paths; `..` is allowed.
    if (seg === '' || seg === '.') return null;
  }
  const combined = baseFolder ? `${baseFolder}/${norm}` : norm;
  const out: string[] = [];
  for (const seg of combined.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return null; // escapes the analysed tree
      out.pop();
    } else {
      out.push(seg);
    }
  }
  if (out.length === 0) return null;
  return out.join('/');
}

/**
 * Follows a link from `startLink` through at most `MAX_LINK_CHAIN` links with cycle
 * detection and returns the resolved target path, or `null` when the chain is too
 * long, loops, or ends at a path that is not a file or directory of the archive.
 */
export function resolveLinkChain(
  startLink: string,
  linkTargets: ReadonlyMap<string, string>,
  seenPaths: ReadonlySet<string>,
): string | null {
  let current = startLink;
  const visited = new Set<string>();
  let linksFollowed = 0;
  for (;;) {
    if (visited.has(current)) return null; // cycle
    visited.add(current);
    const rawTarget = linkTargets.get(current);
    if (rawTarget === undefined) {
      // Not a link: it must be a file or directory the archive actually holds.
      return seenPaths.has(current) ? current : null;
    }
    linksFollowed++;
    if (linksFollowed > MAX_LINK_CHAIN) return null; // chain longer than 8
    const baseFolder = current.includes('/') ? current.slice(0, current.lastIndexOf('/')) : '';
    const next = resolveLinkTarget(baseFolder, rawTarget);
    if (next === null) return null;
    current = next;
  }
}

function validateFetchTreeOptions(options?: FetchTreeOptions): void {
  const maxKeptFiles = options?.maxKeptFiles ?? MAX_KEPT_FILES;
  if (
    typeof maxKeptFiles !== 'number' ||
    !Number.isInteger(maxKeptFiles) ||
    maxKeptFiles < 1 ||
    maxKeptFiles > 3000
  ) {
    throw new ValidationError('maxKeptFiles must be an integer between 1 and 3000');
  }
}

interface StreamLike {
  pipe<T extends NodeJS.WritableStream>(destination: T): T;
  on(event: string, listener: (...args: any[]) => void): this;
  destroy(error?: Error): this;
}

function createAbortHandler(
  timer: NodeJS.Timeout,
  idleTimer: NodeJS.Timeout | undefined,
  nodeStream: StreamLike,
  gunzip: any,
  parser: any,
  reject: (err: Error) => void,
) {
  let aborted = false;
  return (err: Error) => {
    if (aborted) return;
    aborted = true;
    clearTimeout(timer);
    if (idleTimer) clearTimeout(idleTimer);
    try {
      nodeStream.destroy();
    } catch {
      // ignore
    }
    try {
      gunzip.destroy();
    } catch {
      // ignore
    }
    try {
      parser.destroy?.();
    } catch {
      // ignore
    }
    reject(err);
  };
}

export async function readArchive(
  stream: Readable | IncomingMessage,
  options?: FetchTreeOptions,
): Promise<FetchTreeResult> {
  validateFetchTreeOptions(options);

  const tree: Tree = new Map();
  let archiveDiffersFromClone = false;
  let truncated = false;
  let paxShaComment: string | null = null;
  let rawByteCount = 0;
  let decompressedByteCount = 0;
  let entryCount = 0;
  let keptFilesCount = 0;
  let totalKeptBytes = 0;
  const customPredicate = options?.predicate ?? options?.keep;

  const seenPaths = new Set<string>();
  const seenCaseFolds = new Set<string>();
  // Symbolic links are collected during the stream and resolved after the end marker.
  const rawLinks: Array<{ path: string; target: string }> = [];
  const linkTargets = new Map<string, string>();
  // Bytes of files that do not match their own path are held briefly in case a link
  // path that matches the format table reaches them (catalog spec keep-in-memory rule).
  const pendingFiles = new Map<string, { bytes: Uint8Array; executable: boolean; hash: string }>();
  let pendingCount = 0;
  let pendingBytes = 0;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new UpstreamError('Import budget timed out (25 seconds exceeded)'));
    }, TIMEOUT_BUDGET_MS);

    let idleTimer: NodeJS.Timeout | undefined = undefined;

    const nodeStream = stream;
    // gzip is required (tar would also sniff zstd, brotli or plain tar); a pax or GNU meta entry
    // larger than 4 KB is refused by the parser
    const gunzip = createGunzip();
    const parser = new Parser({ maxMetaEntrySize: MAX_PAX_HEADER_BYTES });
    let gzipDone = false;
    let tail = Buffer.alloc(0);
    const rootNames = new Set<string>();

    const abort = createAbortHandler(timer, idleTimer, nodeStream, gunzip, parser, reject);

    parser.on('ignoredEntry', (entry: any) => {
      abort(new UpstreamError(`Archive contains disallowed entry type: ${entry.type}`));
    });

    parser.on('warn', (code: string, message: string) => {
      abort(new UpstreamError(`Archive parse warning: ${code} - ${message}`));
    });

    parser.on('error', (err: any) => {
      abort(new UpstreamError(`Archive parsing error: ${err.message}`));
    });

    parser.on('entry', (entry: any) => {
      if (entryCount > MAX_ENTRIES) {
        // This check will be done before processing the entry
        return;
      }

      entryCount++;
      if (entryCount > MAX_ENTRIES) {
        abort(new UpstreamError('Archive exceeds maximum entry limit (3000 entries)'));
        entry.resume();
        return;
      }

      const type = entry.type;
      const flag = entry.header?.typeflag;

      // Check raw typeflag if present (typeflag '2' is an in-repo symbolic link)
      if (
        flag &&
        flag !== '0' &&
        flag !== '' &&
        flag !== '5' &&
        flag !== 'g' &&
        flag !== 'x' &&
        flag !== '2'
      ) {
        abort(new UpstreamError(`Archive contains disallowed entry typeflag: ${flag}`));
        entry.resume();
        return;
      }

      // Check entry size
      if (
        entry.size !== undefined &&
        (entry.size < 0 || isNaN(entry.size) || entry.size > MAX_DECOMPRESSED_BYTES)
      ) {
        abort(new UpstreamError('Archive entry size is negative, NaN, or exceeds limit'));
        entry.resume();
        return;
      }

      // Check paxShaComment from globalExtended
      if (entry.globalExtended?.comment) {
        paxShaComment = entry.globalExtended.comment.toLowerCase();
      }

      // Check PAX header sizes
      if (entry.extended) {
        for (const [k, v] of Object.entries(entry.extended)) {
          if (typeof v === 'string' && v.length > MAX_PAX_HEADER_BYTES) {
            abort(new UpstreamError(`PAX header ${k} exceeds 4 KB cap`));
            entry.resume();
            return;
          }
        }
      }
      if (entry.globalExtended) {
        for (const [k, v] of Object.entries(entry.globalExtended)) {
          if (typeof v === 'string' && v.length > MAX_PAX_HEADER_BYTES) {
            abort(new UpstreamError(`PAX global header ${k} exceeds 4 KB cap`));
            entry.resume();
            return;
          }
        }
      }

      // Refuse non-regular files, non-directories and non-links; a hard link, device,
      // fifo or sparse entry has another typeflag and is refused above or here.
      if (type !== 'File' && type !== 'Directory' && type !== 'SymbolicLink') {
        abort(
          new UpstreamError(
            `Archive contains disallowed entry type: ${type} (only regular files, directories and symbolic links permitted)`,
          ),
        );
        entry.resume();
        return;
      }

      // Path validation
      let rawPath: string = entry.path || '';

      // Check absolute path
      if (rawPath.startsWith('/') || rawPath.startsWith('\\')) {
        abort(new UpstreamError(`Absolute path in archive is forbidden: ${rawPath}`));
        entry.resume();
        return;
      }

      // Check invalid UTF-8 replacement character
      if (rawPath.includes('�')) {
        abort(new UpstreamError('Invalid UTF-8 in entry path'));
        entry.resume();
        return;
      }

      // Strip the single top-level GitHub folder: <repo>-<sha>/...; a second one is refused
      const rootName = rawPath.split('/')[0]!;
      rootNames.add(rootName);
      if (rootNames.size > 1) {
        abort(new UpstreamError('Archive has more than one top-level directory'));
        entry.resume();
        return;
      }
      if (rawPath.includes('/')) {
        rawPath = rawPath.slice(rawPath.indexOf('/') + 1);
      } else if (type === 'Directory') {
        entry.resume();
        return;
      } else {
        abort(new UpstreamError('Archive has a file outside the top-level directory'));
        entry.resume();
        return;
      }

      if (!rawPath) {
        entry.resume();
        return;
      }

      if (FORBIDDEN_PATH_CHARS.test(rawPath)) {
        abort(new UpstreamError(`Path contains illegal characters: ${JSON.stringify(rawPath)}`));
        return;
      }

      // NFC normalize
      const normPath = rawPath
        .normalize('NFC')
        .replace(/\\/g, '/')
        .replace(/^\/+|\/+$/g, '');

      // Check path segments
      const segments = normPath.split('/');
      for (const seg of segments) {
        if (!seg || seg === '.' || seg === '..') {
          abort(new UpstreamError(`Path contains invalid segments (. or ..): ${normPath}`));
          return;
        }
      }

      if (normPath.length > 200) {
        abort(new UpstreamError(`Path exceeds 200 characters limit: ${normPath}`));
        return;
      }

      // Duplicate and case-fold collision check
      if (seenPaths.has(normPath)) {
        abort(new UpstreamError(`Duplicate path detected: ${normPath}`));
        return;
      }
      seenPaths.add(normPath);

      const caseFolded = normPath.toLowerCase();
      if (seenCaseFolds.has(caseFolded)) {
        abort(new UpstreamError(`Case-fold collision detected: ${normPath}`));
        return;
      }
      seenCaseFolds.add(caseFolded);

      // If directory, nothing more to store
      if (type === 'Directory') {
        entry.resume();
        return;
      }

      // A symbolic link is kept only as a record and never followed; its target is
      // resolved after the end-of-archive marker against the paths seen so far.
      if (type === 'SymbolicLink') {
        const target = typeof entry.linkpath === 'string' ? entry.linkpath : '';
        rawLinks.push({ path: normPath, target });
        linkTargets.set(normPath, target);
        entry.resume();
        return;
      }

      const executable = (entry.mode & 0o111) !== 0;

      const isCandidate = customPredicate
        ? customPredicate(normPath, entry.mode)
        : isDefaultFormatFile(normPath);

      const isArchiveFile = isArchive(normPath);
      let isBinaryFile = isKnownBinaryExtension(normPath);
      let checkedFirstChunk = false;
      let fileTooLarge = false;
      let fileTooMany = false;
      let willKeep = isCandidate && !isArchiveFile && !isBinaryFile;

      if (willKeep && keptFilesCount >= (options?.maxKeptFiles ?? MAX_KEPT_FILES)) {
        truncated = true;
        willKeep = false;
        fileTooMany = true;
      }

      // A file whose own path does not match may still be reached by a link path that
      // does; hold its bytes briefly (bounded) and decide after link resolution.
      const isPendingCandidate = !isCandidate && !isArchiveFile && !isBinaryFile;
      const pendingChunks: Buffer[] = [];
      let pendingDropped = false;

      const chunks: Buffer[] = [];
      const gitattributesChunks: Buffer[] = [];
      const hashObj = createHash('sha256');

      entry.on('data', (chunk: Buffer) => {
        hashObj.update(chunk);

        if (!checkedFirstChunk) {
          checkedFirstChunk = true;
          if (chunk.includes(0)) {
            isBinaryFile = true;
            willKeep = false;
            chunks.length = 0;
            if (isPendingCandidate) {
              pendingDropped = true;
              pendingChunks.length = 0;
            }
          }
        }

        if (normPath === '.gitattributes') {
          const gitattributesTotal = gitattributesChunks.reduce((acc, b) => acc + b.length, 0);
          if (gitattributesTotal + chunk.length <= 64 * 1024) {
            gitattributesChunks.push(chunk);
          }
        }

        if (willKeep) {
          chunks.push(chunk);
          const totalChunkBytes = chunks.reduce((acc, b) => acc + b.length, 0);
          const maxCap = normPath.toLowerCase().includes('licen')
            ? MAX_LICENSE_FILE_SIZE
            : MAX_FILE_SIZE;
          if (totalChunkBytes > maxCap) {
            if (customPredicate) {
              fileTooLarge = true;
              willKeep = false;
              chunks.length = 0;
            } else {
              abort(new UpstreamError(`File size exceeds limit for ${normPath}`));
            }
          }
        } else if (isPendingCandidate && !pendingDropped) {
          pendingChunks.push(chunk);
          const totalPending = pendingChunks.reduce((acc, b) => acc + b.length, 0);
          if (totalPending > MAX_FILE_SIZE) {
            pendingDropped = true;
            pendingChunks.length = 0;
          }
        }
      });

      entry.on('end', () => {
        const fileHash = hashObj.digest('hex');

        if (normPath === '.gitattributes') {
          const gaBytes = Buffer.concat(gitattributesChunks);
          const text = new TextDecoder('utf-8').decode(gaBytes);
          if (/export-ignore|export-subst/i.test(text)) {
            archiveDiffersFromClone = true;
          }
        }

        if (willKeep && !fileTooLarge && chunks.length > 0) {
          const fullBytes = new Uint8Array(Buffer.concat(chunks));
          if (totalKeptBytes + fullBytes.length > MAX_TOTAL_KEPT_BYTES) {
            truncated = true;
            tree.set(normPath, { hash: fileHash, executable, omitted: 'too_many_files' });
          } else {
            keptFilesCount++;
            totalKeptBytes += fullBytes.length;
            tree.set(normPath, { bytes: fullBytes, executable, hash: fileHash });
          }
        } else if (fileTooLarge) {
          // The bytes are dropped but the path is kept, and the marker is what
          // the scan reports as `skipped: too_large` (security review F2).
          tree.set(normPath, { hash: fileHash, executable, omitted: 'too_large' });
        } else if (fileTooMany) {
          tree.set(normPath, { hash: fileHash, executable, omitted: 'too_many_files' });
        } else {
          tree.set(normPath, { hash: fileHash, executable });
          if (
            isPendingCandidate &&
            !pendingDropped &&
            pendingChunks.length > 0 &&
            pendingCount < (options?.maxKeptFiles ?? MAX_KEPT_FILES)
          ) {
            const fullBytes = new Uint8Array(Buffer.concat(pendingChunks));
            if (pendingBytes + fullBytes.length <= MAX_TOTAL_KEPT_BYTES) {
              pendingFiles.set(normPath, { bytes: fullBytes, executable, hash: fileHash });
              pendingCount++;
              pendingBytes += fullBytes.length;
            }
          }
        }
      });
    });

    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        abort(new UpstreamError('Archive download chunk idle timeout exceeded'));
      }, IDLE_TIMEOUT_MS);
    };

    resetIdle();

    nodeStream.on('data', (c: Buffer) => {
      resetIdle();
      rawByteCount += c.length;
      if (rawByteCount > MAX_RAW_BYTES) {
        abort(new UpstreamError('Raw network archive exceeds 20 MB limit'));
      }
    });

    nodeStream.on('error', (err: any) => abort(new UpstreamError(`Stream error: ${err.message}`)));
    gunzip.on('error', (err: any) =>
      abort(new UpstreamError(`Archive gzip error: ${err.message}`)),
    );
    parser.on('error', (err: any) =>
      abort(new UpstreamError(`Archive parsing error: ${err.message}`)),
    );

    // Every decompressed byte counts (headers, padding and pax records included); the tail must be
    // the end-of-archive marker (1024 zero bytes) and nothing may follow the gzip member
    gunzip.on('data', (c: Buffer) => {
      decompressedByteCount += c.length;
      if (decompressedByteCount > MAX_DECOMPRESSED_BYTES) {
        abort(new UpstreamError('Decompressed archive exceeds 100 MB limit'));
        return;
      }
      tail = Buffer.concat([tail, c]).subarray(-1024);
    });
    gunzip.on('end', () => {
      const endsWithMarker =
        tail.length === 1024 && decompressedByteCount % 512 === 0 && tail.every((x) => x === 0);
      if (!endsWithMarker) {
        abort(new UpstreamError('Archive is truncated or has no end-of-archive marker'));
        return;
      }
      if (gunzip.bytesWritten < rawByteCount) {
        abort(new UpstreamError('Archive has trailing data after the gzip stream'));
        return;
      }
      gzipDone = true;
    });

    parser.on('finish', () => {
      clearTimeout(timer);
      if (idleTimer) clearTimeout(idleTimer);
      if (!gzipDone) {
        abort(new UpstreamError('Archive ended before the gzip stream was complete'));
        return;
      }

      // Pax comment check: must match resolved commit SHA if pax header was present
      if (paxShaComment && options?.sha && paxShaComment !== options.sha.toLowerCase()) {
        abort(new UpstreamError('PAX global header SHA does not match resolved commit SHA'));
        return;
      }

      // A link is a leaf: no entry may live under a link path, or one composed path
      // would name two different files.
      for (const seen of seenPaths) {
        for (let i = seen.indexOf('/'); i !== -1; i = seen.indexOf('/', i + 1)) {
          if (linkTargets.has(seen.slice(0, i))) {
            abort(new UpstreamError(`Entry lives under a symbolic link: ${seen}`));
            return;
          }
        }
      }

      // Resolve collected links after the end marker; any link that is absolute, leaves
      // the tree, dangles, loops or chains longer than 8 aborts the whole import.
      const resolvedLinks: LinkRecord[] = [];
      for (const rl of rawLinks) {
        const target = resolveLinkChain(rl.path, linkTargets, seenPaths);
        if (target === null) {
          abort(new UpstreamError(`Symbolic link does not resolve inside the archive: ${rl.path}`));
          return;
        }
        resolvedLinks.push({ path: rl.path, target });
      }

      // Keep-in-memory rule: a file is kept when its own path or a link path reaching it
      // matches the format table. Promote pending bytes reached by a matching link path.
      if (resolvedLinks.length * tree.size > MAX_LINK_FILE_PAIRS) {
        abort(new UpstreamError('Too many links for the number of files in the archive'));
        return;
      }
      if (resolvedLinks.length > 0 && pendingFiles.size > 0) {
        const matches = (path: string, mode: number): boolean =>
          customPredicate ? customPredicate(path, mode) : isDefaultFormatFile(path);
        const reachingLinkPaths = new Map<string, string[]>();
        const addReaching = (file: string, linkPath: string) => {
          const list = reachingLinkPaths.get(file);
          if (list) list.push(linkPath);
          else reachingLinkPaths.set(file, [linkPath]);
        };
        for (const link of resolvedLinks) {
          if (tree.has(link.target)) {
            // The link points straight at a file.
            addReaching(link.target, link.path);
          } else {
            // The link points at a directory: every file under it is reached.
            const prefix = `${link.target}/`;
            for (const file of tree.keys()) {
              if (file.startsWith(prefix)) {
                addReaching(file, `${link.path}/${file.slice(prefix.length)}`);
              }
            }
          }
        }
        // A file a link path makes selectable but whose bytes were never held (buffer cap)
        // must not pass as scanned: mark it omitted so the scan reports it as capped.
        for (const [file, linkPaths] of reachingLinkPaths) {
          const entry = tree.get(file);
          if (!entry || entry.bytes || entry.omitted || pendingFiles.has(file)) continue;
          if (linkPaths.some((lp) => matches(lp, entry.executable ? 0o111 : 0))) {
            tree.set(file, { ...entry, omitted: 'too_many_files' });
          }
        }
        for (const [file, pending] of pendingFiles) {
          const linkPaths = reachingLinkPaths.get(file);
          if (!linkPaths) continue;
          const mode = pending.executable ? 0o111 : 0;
          if (linkPaths.some((lp) => matches(lp, mode))) {
            tree.set(file, {
              bytes: pending.bytes,
              executable: pending.executable,
              hash: pending.hash,
            });
          }
        }
      }

      resolve({
        tree,
        archiveDiffersFromClone,
        ...(truncated ? { truncated: true } : {}),
        ...(resolvedLinks.length > 0 ? { links: resolvedLinks } : {}),
      });
    });

    nodeStream.pipe(gunzip).pipe(parser);
  });
}

export { validateFetchTreeOptions };
export type { FetchTreeOptions, FetchTreeResult, FilePredicate, LinkRecord };
