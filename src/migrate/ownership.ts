import { opendirSync } from 'node:fs';
import { join } from 'node:path';
import { compareCodeUnit } from '@arnesa/compile';
import { parseJsonSafe } from '@arnesa/phf';
import { LOCK_FILE, readLock } from '../install/lock';
import type { Lock } from '../install/lock';
import { unmergeJson } from '../install/merge';
import { diskProblem } from '../install/safe-write';
import { redact } from '../mcp/redact';
import type { ProjectRead } from './read-project';

export type ProjectFiles = ProjectRead['files'];

/** A migration report line, not a compile notice: `ARNESA_INSTALLED` lives in the CLI only (design D11). */
export interface InstalledNotice {
  code: 'ARNESA_INSTALLED';
  slug: string;
  message: string;
}

export interface Ownership {
  /** The input without what Arnesa installed; the same entries are shared, never mutated. */
  files: ProjectFiles;
  /** One per slug that had something removed, sorted by slug. */
  notices: InstalledNotice[];
  slugs: string[];
}

const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** A directory under `.arnesa/` is only a list of names; a hostile repository could make it huge. */
const MAX_LISTED = 1000;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** The slug-shaped directory names under `.arnesa/<dir>/`, without opening anything inside them. */
function listSlugs(root: string, dir: string): string[] {
  const rel = `.arnesa/${dir}`;
  if (diskProblem(root, `${rel}/x`)) return [];
  let handle;
  try {
    handle = opendirSync(join(root, rel));
  } catch {
    return [];
  }
  const names: string[] = [];
  try {
    for (let e = handle.readSync(); e && names.length < MAX_LISTED; e = handle.readSync()) {
      if (e.isDirectory() && SLUG.test(e.name)) names.push(e.name);
    }
  } finally {
    handle.closeSync();
  }
  return names;
}

/** An invalid or linked lock is no lock here: the directories still name the slugs. */
function lockOrNull(root: string): Lock | null {
  if (diskProblem(root, LOCK_FILE)) return null;
  try {
    return readLock(root);
  } catch {
    return null;
  }
}

const textOf = (file: { bytes: Uint8Array }): string => Buffer.from(file.bytes).toString('utf8');

/**
 * The file as plain JSON text, read as the project readers read it (comments are allowed), so an
 * Arnesa entry in a commented `.mcp.json` or `opencode.jsonc` is still recognised. Null when it is not JSON.
 */
function plainJson(file: { bytes: Uint8Array }, path: string): string | null {
  const { data, problem } = parseJsonSafe(file.bytes, path, true);
  return problem ? null : JSON.stringify(data);
}

/**
 * Removes what Arnesa installed from the files a migration is about to read, so the user's own
 * content is all that is left: files and JSON entries the lock records, and names with the `<slug>-`
 * prefix of every slug the lock or `.arnesa/hooks|licenses/` knows (the lock may be deleted).
 * Well-formed marker blocks stay in the text; the rule reader strips them and refuses forged ones.
 */
export function excludeArnesaInstalled(
  root: string,
  files: ProjectFiles,
  options: { to: string },
): Ownership {
  const out: ProjectFiles = new Map(files);
  const hits = new Set<string>();
  const lock = lockOrNull(root);

  for (const [slug, install] of Object.entries(lock?.installs ?? {})) {
    for (const record of install.files) {
      const file = out.get(record.path);
      if (!file) continue;
      if (record.mode === 'create') {
        out.delete(record.path);
        hits.add(slug);
      } else if (record.mode === 'block') {
        if (textOf(file).includes(`arnesa:begin ${record.blockId}`)) hits.add(slug);
      } else {
        // `added` names the entries the install put inside the user's file; the container key stays.
        const text = plainJson(file, record.path);
        if (text === null) continue;
        const removed = unmergeJson(text, record.added, []);
        if (removed && removed.text !== unmergeJson(text, [], [])?.text) {
          out.set(record.path, { ...file, bytes: Buffer.from(removed.text) });
          hits.add(slug);
        }
      }
    }
  }

  const slugs = [
    ...new Set([
      ...Object.keys(lock?.installs ?? {}),
      ...listSlugs(root, 'hooks'),
      ...listSlugs(root, 'licenses'),
    ]),
  ].sort(compareCodeUnit);

  for (const slug of slugs) {
    const prefix = `${slug}-`;
    for (const [path, file] of out) {
      if (path.split('/').some((segment) => segment.startsWith(prefix))) {
        out.delete(path);
        hits.add(slug);
      } else if (/\.jsonc?$/.test(path) && dropPrefixedEntries(out, path, file, prefix)) {
        hits.add(slug);
      } else if (/\.toml$/.test(path) && dropPrefixedToml(out, path, file, prefix)) {
        hits.add(slug);
      }
    }
  }

  // Slugs come from the filesystem: what leaves this function is redacted.
  const found = slugs.filter((slug) => hits.has(slug)).map((slug) => redact(slug));
  return {
    files: out,
    slugs: found,
    notices: found.map((slug) => ({
      code: 'ARNESA_INSTALLED',
      slug,
      message: `Installed by Arnesa as ${slug}; run: arnesa install ${slug} --runtime ${redact(options.to)}`,
    })),
  };
}

/** Deletes `<slug>-` entries one level below each top-level object (`mcpServers`, `mcp`, ...); true when any went. */
function dropPrefixedEntries(
  out: ProjectFiles,
  path: string,
  file: { bytes: Uint8Array },
  prefix: string,
): boolean {
  const doc: unknown = parseJsonSafe(file.bytes, path, true).data;
  if (!isObject(doc)) return false;
  let changed = false;
  for (const container of Object.values(doc)) {
    if (!isObject(container)) continue;
    for (const name of Object.keys(container).filter((k) => k.startsWith(prefix))) {
      delete container[name];
      changed = true;
    }
  }
  if (changed) out.set(path, { ...file, bytes: Buffer.from(`${JSON.stringify(doc, null, 2)}\n`) });
  return changed;
}

/** A TOML table header line, e.g. `[mcp_servers.h1-server]` (not a `[[...]]` array-of-tables header). */
function tomlTableHeader(line: string): { key: string } | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']') || trimmed.startsWith('[[')) return null;
  return { key: trimmed.slice(1, -1).trim() };
}

/** Removes `[mcp_servers.<slug>-...]` tables (and their sub-tables) from TOML text. */
function dropPrefixedTomlEntries(text: string, prefix: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let skip = false;
  let skipDepth = 0;
  for (const line of lines) {
    const header = tomlTableHeader(line);
    if (!header) {
      if (!skip) out.push(line);
      continue;
    }
    const segments = header.key.split('.');
    const last = segments[segments.length - 1] ?? '';
    const isServerTable = segments[0] === 'mcp_servers' && last.startsWith(prefix);
    if (skip) {
      if (segments.length <= skipDepth) {
        skip = isServerTable;
        skipDepth = isServerTable ? segments.length : 0;
        if (!skip) out.push(line);
      }
    } else {
      skip = isServerTable;
      skipDepth = isServerTable ? segments.length : 0;
      if (!skip) out.push(line);
    }
  }
  return out.join('\n');
}

/** Drops `<slug>-` mcp servers from a TOML file; true when the file changed. */
function dropPrefixedToml(
  out: ProjectFiles,
  path: string,
  file: { bytes: Uint8Array },
  prefix: string,
): boolean {
  const text = textOf(file);
  const next = dropPrefixedTomlEntries(text, prefix);
  if (next !== text) {
    out.set(path, { ...file, bytes: Buffer.from(next) });
    return true;
  }
  return false;
}
