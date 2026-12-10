import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  opendirSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { COMPILE_CAPS, READERS, compareCodeUnit } from '@arnesa/compile';
import type { AdapterTable, Notice, TableEntry } from '@arnesa/compile';
import { destinationProblem } from '../install/paths';
import { diskProblem } from '../install/safe-write';
import { SECRET_PATTERNS } from '../mcp/redact';

/** HARD credential names: never opened, never exempt, for every file kind and every extension. */
const CREDENTIAL_NAME_HARD =
  /^\.env|\.(pem|key|p8|p12|pfx|jks|keystore|ppk|kdbx|gpg|tfvars|token)$|^id_(rsa|dsa|ecdsa|ed25519)|^(\.npmrc|\.netrc|\.pypirc|\.git-credentials|auth\.json)$|^credentials|^service-account.*\.json$/i;

/** SOFT credential names: match only because of the word `secret`. Skipped as today EXCEPT for rule/command .md files. */
const CREDENTIAL_NAME_SOFT = /secret/i;

/** Files of a skill directory sit at most this many segments below the skill root's parent (the skill name counts). */
const MAX_DEPTH = 6;

const NOFOLLOW = constants.O_NOFOLLOW ?? 0; // undefined on Windows
const NONBLOCK = constants.O_NONBLOCK ?? 0; // a swapped-in FIFO must not block the open

export type ReadCaps = Record<keyof typeof COMPILE_CAPS, number>;

export interface ReadOptions {
  caps?: Partial<ReadCaps>;
  /** Defaults to the user's home directory; a project that is the home directory is refused. */
  homeDir?: string;
  /** Test seam: runs between the `lstat` and the `open` of each file, where a hostile process could swap it. */
  beforeOpen?: (path: string) => void;
  /** Test seam: runs right after the link check of a file or directory and before it is `lstat`ed or listed. */
  afterPathCheck?: (path: string) => void;
}

export interface ProjectRead {
  /** Posix paths relative to the project root, ready for `readProject(table, files, ...)`. Empty when `problem` is set. */
  files: Map<string, { bytes: Uint8Array; executable?: boolean }>;
  skipped: { path: string; reason: string }[];
  notices: Notice[];
  problem?: { code: 'SOURCE_TOO_LARGE' | 'PROJECT_IS_HOME'; message: string };
}

/** Thrown to stop the walk the moment a cap is passed; carries the message of the `SOURCE_TOO_LARGE` problem. */
class SourceTooLarge extends Error {}

interface Walk {
  root: string;
  realRoot: string;
  caps: ReadCaps;
  /** Every directory entry listed, files and directories alike: bounds the listing itself. */
  maxEntries: number;
  beforeOpen?: (path: string) => void;
  afterPathCheck?: (path: string) => void;
  files: ProjectRead['files'];
  skipped: ProjectRead['skipped'];
  notices: Notice[];
  seen: Set<string>;
  noted: Set<TableEntry>;
  entries: number;
  fileCount: number;
  totalBytes: number;
}

const samePath = (a: string, b: string): boolean =>
  process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

const realPath = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

/**
 * True when `rel` still resolves to itself below the real root. `O_NOFOLLOW` guards only the last
 * component, so an ancestor swapped for a link after the link check is caught here, on every platform.
 */
function resolvesToItself(w: Walk, rel: string): boolean {
  try {
    return samePath(realpathSync.native(join(w.root, rel)), join(w.realRoot, ...rel.split('/')));
  } catch {
    return false;
  }
}

/** Why a directory may not be listed: the checks that judge a file path, applied to a probe child. */
const locationProblem = (w: Walk, dir: string): string | null =>
  destinationProblem(`${dir}/x`) ?? diskProblem(w.root, `${dir}/x`);

function listDir(w: Walk, dir: string): string[] {
  const problem = locationProblem(w, dir);
  if (problem) {
    w.skipped.push({ path: dir, reason: problem });
    return [];
  }
  w.afterPathCheck?.(dir);
  let handle;
  try {
    handle = opendirSync(join(w.root, dir));
  } catch {
    return []; // absent, or not a directory: nothing to read
  }
  const names: string[] = [];
  try {
    if (!resolvesToItself(w, dir)) {
      w.skipped.push({ path: dir, reason: 'resolves outside its own path (link)' });
      return [];
    }
    for (let e = handle.readSync(); e; e = handle.readSync()) {
      if (++w.entries > w.maxEntries) {
        throw new SourceTooLarge(`${dir}: more than ${w.maxEntries} entries`);
      }
      names.push(e.name);
    }
  } finally {
    handle.closeSync();
  }
  return names.sort(compareCodeUnit);
}

const skip = (w: Walk, path: string, reason: string): void => {
  w.skipped.push({ path, reason });
};

/** Opens without following links, checks the open handle against the `lstat`, and reads at most the cap. */
function openAndRead(w: Walk, rel: string, before: BigIntStats): Buffer | string {
  const full = join(w.root, rel);
  let fd: number;
  try {
    fd = openSync(full, constants.O_RDONLY | NOFOLLOW | NONBLOCK);
  } catch {
    return 'could not be opened without following links';
  }
  try {
    const st = fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.nlink !== 1n || st.dev !== before.dev || st.ino !== before.ino) {
      return 'changed while being read';
    }
    if (!resolvesToItself(w, rel)) return 'resolves outside its own path (link)';
    const size = Number(st.size);
    if (size > w.caps.maxFileBytes) {
      throw new SourceTooLarge(`${rel}: larger than ${w.caps.maxFileBytes} bytes`);
    }
    const buf = Buffer.alloc(size + 1);
    let n = 0;
    while (n < buf.length) {
      const r = readSync(fd, buf, n, buf.length - n, null);
      if (r === 0) break;
      n += r;
    }
    return n === size ? buf.subarray(0, n) : 'changed while being read';
  } finally {
    closeSync(fd);
  }
}

function visitFile(w: Walk, entry: TableEntry, rel: string, scan: boolean): void {
  if (w.seen.has(rel)) return;
  w.seen.add(rel);
  const base = basename(rel);
  const isHard = CREDENTIAL_NAME_HARD.test(base);
  const isSoft = !isHard && CREDENTIAL_NAME_SOFT.test(base);
  const isRuleOrCommandMd =
    (entry.kind === 'rule' || entry.kind === 'command') && rel.toLowerCase().endsWith('.md');
  if (isHard || (isSoft && !isRuleOrCommandMd))
    return skip(w, rel, 'credential-named file, not opened');
  const problem = destinationProblem(rel) ?? diskProblem(w.root, rel);
  if (problem) return skip(w, rel, problem);

  w.afterPathCheck?.(rel);
  let before: BigIntStats;
  try {
    before = lstatSync(join(w.root, rel), { bigint: true });
  } catch {
    return; // absent
  }
  if (!before.isFile()) return skip(w, rel, 'not a regular file, not opened');
  if (before.nlink > 1n) return skip(w, rel, 'hard-linked file, not opened');
  if (Number(before.size) > w.caps.maxFileBytes) {
    throw new SourceTooLarge(`${rel}: larger than ${w.caps.maxFileBytes} bytes`);
  }
  if (w.fileCount >= w.caps.maxFiles) {
    throw new SourceTooLarge(`${dirname(rel)}: more than ${w.caps.maxFiles} files`);
  }
  if (w.totalBytes + Number(before.size) > w.caps.maxTotalBytes) {
    throw new SourceTooLarge(`${dirname(rel)}: more than ${w.caps.maxTotalBytes} bytes in total`);
  }

  w.beforeOpen?.(rel);
  const read = openAndRead(w, rel, before);
  if (typeof read === 'string') return skip(w, rel, read);
  w.fileCount += 1;
  w.totalBytes += read.byteLength;

  const text = read.toString('utf8');
  if (scan && SECRET_PATTERNS.some((re) => text.search(re) !== -1)) {
    skip(w, rel, 'a secret pattern matched, not copied');
    w.notices.push({
      kind: entry.kind,
      component: null,
      code: 'SECRET_VALUE',
      message: `${rel}: a secret pattern matched; the file was not copied.`,
    });
    return;
  }
  const executable = (Number(before.mode) & 0o111) !== 0;
  w.files.set(rel, executable ? { bytes: read, executable } : { bytes: read });
}

type Visit = (w: Walk, entry: TableEntry, rel: string, scan: boolean) => void;

/** A file at the path of a kind whose layout is not verified: named in the report, never opened. */
const noteUnread: Visit = (w, entry, rel) => {
  if (w.noted.has(entry)) return;
  try {
    lstatSync(join(w.root, rel));
  } catch {
    return;
  }
  w.noted.add(entry);
  w.notices.push({
    kind: entry.kind,
    component: null,
    code: entry.status === 'unverified' ? 'UNVERIFIED_DESTINATION' : 'NOT_CONVERTIBLE',
    message: `${rel}: no layout is verified for reading ${entry.kind}; the file was not read.`,
  });
};

/** Walks one skill directory below `depth` segments, in code-unit order; deeper levels are skipped. */
function walkSkill(
  w: Walk,
  entry: TableEntry,
  dir: string,
  depth: number,
  scan: boolean,
  visit: Visit = visitFile,
): void {
  if (depth >= MAX_DEPTH) return skip(w, dir, `deeper than ${MAX_DEPTH} levels`);
  for (const name of listDir(w, dir)) {
    const rel = `${dir}/${name}`;
    let st;
    try {
      st = lstatSync(join(w.root, rel));
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) skip(w, rel, 'symlink');
    else if (st.isDirectory()) walkSkill(w, entry, rel, depth + 1, scan, visit);
    else visit(w, entry, rel, scan);
  }
}

function walkTemplate(
  w: Walk,
  entry: TableEntry,
  template: string,
  scan: boolean,
  visit: Visit = visitFile,
): void {
  if (!template.includes('{')) return visit(w, entry, template, scan);

  const isDir = template.endsWith('/');
  const trimmed = isDir ? template.slice(0, -1) : template;
  const cut = trimmed.lastIndexOf('/');
  const base = trimmed.slice(0, cut);
  const segment = trimmed.slice(cut + 1);
  // A placeholder above the last segment, or in the root, is never listed.
  if (cut <= 0 || base.includes('{')) return;
  const prefix = segment.slice(0, segment.indexOf('{'));
  const suffix = segment.slice(segment.lastIndexOf('}') + 1);

  for (const name of listDir(w, base)) {
    const rel = `${base}/${name}`;
    if (isDir) {
      let st;
      try {
        st = lstatSync(join(w.root, rel));
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) skip(w, rel, 'symlink');
      else if (st.isDirectory()) walkSkill(w, entry, rel, 1, scan, visit);
    } else {
      let st;
      try {
        st = lstatSync(join(w.root, rel));
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        skip(w, rel, 'subdirectory not read');
      } else if (
        name.length > prefix.length + suffix.length &&
        name.startsWith(prefix) &&
        name.endsWith(suffix)
      ) {
        visit(w, entry, rel, scan);
      }
    }
  }
}

/**
 * Reads the source runtime's project files: only the locations the table's verified entries name,
 * bounded while walking, never following a link and never opening a credential-named file.
 * Structured configs (`mcp-*`, `hooks-*`) are screened by their own readers; every other copied
 * text file is scanned with the redaction patterns here.
 */
export function readProjectFiles(
  root: string,
  table: AdapterTable,
  options: ReadOptions = {},
): ProjectRead {
  const realRoot = realPath(root);
  const w: Walk = {
    root,
    realRoot,
    caps: { ...COMPILE_CAPS, ...options.caps },
    maxEntries: (options.caps?.maxFiles ?? COMPILE_CAPS.maxFiles) * 5,
    beforeOpen: options.beforeOpen,
    afterPathCheck: options.afterPathCheck,
    files: new Map(),
    skipped: [],
    notices: [],
    seen: new Set(),
    noted: new Set(),
    entries: 0,
    fileCount: 0,
    totalBytes: 0,
  };
  const refused = (code: NonNullable<ProjectRead['problem']>['code'], message: string) => ({
    files: new Map<string, { bytes: Uint8Array; executable?: boolean }>(),
    skipped: w.skipped,
    notices: w.notices,
    problem: { code, message },
  });

  if (samePath(realRoot, realPath(options.homeDir ?? homedir()))) {
    return refused(
      'PROJECT_IS_HOME',
      'The project directory is the home directory; nothing was read.',
    );
  }
  try {
    for (const entry of table.entries) {
      if (entry.path && (entry.status === 'unverified' || entry.status === 'absent')) {
        walkTemplate(w, entry, entry.path, false, noteUnread);
        continue;
      }
      if (entry.status !== 'verified' || !entry.format || !Object.hasOwn(READERS, entry.format)) {
        continue;
      }
      const scan = !/^(mcp|hooks)-/.test(entry.format);
      for (const template of [...(entry.path ? [entry.path] : []), ...(entry.readFrom ?? [])]) {
        walkTemplate(w, entry, template, scan);
      }
    }
  } catch (error) {
    if (error instanceof SourceTooLarge) return refused('SOURCE_TOO_LARGE', error.message);
    throw error;
  }
  return { files: w.files, skipped: w.skipped, notices: w.notices };
}
