import { TRANSFORMS } from './transforms';
import { canonicalJson, compareCodeUnit, sha256, utf8 } from './safe';
import {
  AdapterTableSchema,
  COMPILE_CAPS,
  type AdapterTable,
  type CompileFailure,
  type CompileResult,
  type CompileSource,
  type Notice,
  type OutputItem,
} from './types';

const LICENSE_FILE = /^(LICENSE|LICENCE|COPYING|NOTICE)(\.[A-Za-z0-9]+)?$/i;

/** Parses a table and checks it against the registry; a bad table is a programming error and throws. */
export function loadTable(raw: unknown): AdapterTable {
  const table = AdapterTableSchema.parse(raw);
  for (const e of table.entries) {
    if (e.status === 'unverified') continue;
    if (e.status === 'absent') continue;
    if (!e.format || !(e.format in TRANSFORMS)) {
      throw new Error(`${table.runtime}/${e.kind}: unknown format ${String(e.format)}`);
    }
    if (!e.path) throw new Error(`${table.runtime}/${e.kind}: a verified entry needs a path`);
    if (e.mode === 'merge-json' && !e.key) {
      throw new Error(`${table.runtime}/${e.kind}: merge-json needs a key`);
    }
  }
  return table;
}

/** Licence files and a provenance note, so an installed harness always carries its origin. */
function provenance(source: CompileSource): OutputItem[] {
  if (source.local) return [];
  const base = `.arnesa/licenses/${source.slug}`;
  const items: OutputItem[] = [];
  for (const [path, entry] of source.tree) {
    if (path.includes('/') || !LICENSE_FILE.test(path) || !entry.bytes) continue;
    items.push({
      kind: 'license',
      component: null,
      path: `${base}/${path}`,
      mode: 'create',
      bytes: entry.bytes,
      executable: false,
      sha256: sha256(entry.bytes),
    });
  }
  const note = utf8(
    [
      `name: ${source.name}`,
      `source: ${source.sourceUrl}`,
      `commit: ${source.commit}`,
      `licence: ${source.spdx ?? 'unknown'}`,
      `author: ${source.author}`,
      '',
    ].join('\n'),
  );
  items.push({
    kind: 'license',
    component: null,
    path: `${base}/SOURCE.txt`,
    mode: 'create',
    bytes: note,
    executable: false,
    sha256: sha256(note),
  });
  return items;
}

const identity = (i: OutputItem) =>
  i.mode === 'merge-json'
    ? { path: i.path, mode: i.mode, key: i.key, sha256: i.sha256 }
    : i.mode === 'block'
      ? { path: i.path, mode: i.mode, blockId: i.blockId, sha256: i.sha256 }
      : { path: i.path, mode: i.mode, sha256: i.sha256 };

export function manifestHash(
  table: Pick<AdapterTable, 'runtime' | 'adapterVersion'>,
  source: Pick<CompileSource, 'commit' | 'contentHash'>,
  items: readonly OutputItem[],
): string {
  return sha256(
    canonicalJson({
      runtime: table.runtime,
      adapterVersion: table.adapterVersion,
      commit: source.commit,
      contentHash: source.contentHash,
      items: items
        .map(identity)
        .sort((a, b) => compareCodeUnit(canonicalJson(a), canonicalJson(b))),
    }),
  );
}

export function itemSize(item: OutputItem): number {
  return item.mode === 'create'
    ? item.bytes.byteLength
    : item.mode === 'block'
      ? utf8(item.text).byteLength
      : utf8(canonicalJson(item.value)).byteLength;
}

/** The whole compile for one runtime. The engine knows tables and transforms, never a runtime name. */
export function compile(
  table: AdapterTable,
  source: CompileSource,
): CompileResult | CompileFailure {
  const items: OutputItem[] = [];
  const notices: Notice[] = [];
  for (const entry of table.entries) {
    const components = source.components.filter((c) => c.kind === entry.kind);
    if (components.length === 0) continue;
    if (entry.status === 'unverified') {
      for (const c of components) {
        notices.push({
          kind: entry.kind,
          component: c.name,
          code: 'UNVERIFIED_DESTINATION',
          message: `The ${table.runtime} layout for ${entry.kind} is not verified, so nothing is written.`,
        });
      }
      continue;
    }
    if (entry.status === 'absent') {
      const note = entry.note ?? 'no destination is documented';
      for (const c of components) {
        notices.push({
          kind: entry.kind,
          component: c.name,
          code: 'NOT_CONVERTIBLE',
          message: `${table.runtime} documents no project-level ${entry.kind}: ${note}`,
        });
      }
      continue;
    }
    const out = (TRANSFORMS[entry.format as string] as NonNullable<(typeof TRANSFORMS)[string]>)(
      components,
      { source, entry },
    );
    items.push(...out.items);
    notices.push(...out.notices);
  }
  const covered = new Set(table.entries.map((e) => e.kind));
  for (const c of source.components) {
    if (covered.has(c.kind)) continue;
    notices.push({
      kind: c.kind,
      component: c.name,
      code: 'UNVERIFIED_DESTINATION',
      message: `The ${table.runtime} table has no layout for ${c.kind}, so nothing is written.`,
    });
  }
  if (items.length > 0) items.push(...provenance(source));

  const seen = new Map<string, OutputItem>();
  for (const item of items) {
    if (item.mode !== 'create') continue;
    const prior = seen.get(item.path);
    if (prior && prior.sha256 !== item.sha256) {
      notices.push({
        kind: item.kind,
        component: item.component,
        code: 'NOT_CONVERTIBLE',
        message: `Two components write different content to ${item.path}; the first is kept.`,
      });
    }
    if (!prior) seen.set(item.path, item);
  }
  const unique = items.filter((i) => i.mode !== 'create' || seen.get(i.path) === i);

  let total = 0;
  for (const item of unique) {
    const bytes = itemSize(item);
    total += bytes;
    if (bytes > COMPILE_CAPS.maxFileBytes) {
      return {
        error: 'TOO_LARGE',
        message: `${item.path} is larger than ${COMPILE_CAPS.maxFileBytes} bytes.`,
      };
    }
  }
  if (unique.length > COMPILE_CAPS.maxFiles || total > COMPILE_CAPS.maxTotalBytes) {
    return { error: 'TOO_LARGE', message: 'The compiled output exceeds the size caps.' };
  }
  return {
    runtime: table.runtime,
    adapterVersion: table.adapterVersion,
    items: unique,
    notices,
    manifestHash: manifestHash(table, source, unique),
  };
}
