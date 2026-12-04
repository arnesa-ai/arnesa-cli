import { buildImport } from './importer';
import { type Tree, type BuildImportResult } from './types';
import { type LinkRecord } from './types';

export interface ReapplyImportOptions {
  repoUrl?: string;
  subpath?: string;
  commit?: string;
  excluded?: Array<{ path: string; reason?: string } | string>;
  links?: LinkRecord[];
  /** When explicitly false, `buildImport` skips `detectExclusions` and re-applies
   * exactly the stored exclusion list (`excluded`). Default true keeps today's
   * detection behaviour. */
  detectExclusions?: boolean;
  /** For a card (BP D67): the excluded-repository policy does not apply. */
  allowRefusedRepository?: boolean;
}

export interface ReapplyImportResult {
  tree: Tree;
  contentHash: string;
  importResult: BuildImportResult;
}

export function reapplyImport(rawTree: Tree, options: ReapplyImportOptions): ReapplyImportResult {
  const subpath = options.subpath
    ? options.subpath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    : '';
  const excludePaths = options.excluded?.map((e) => (typeof e === 'string' ? e : e.path)) ?? [];

  const importResult = buildImport(rawTree, {
    repoUrl: options.repoUrl ?? 'https://github.com/unknown/unknown',
    commit: options.commit ?? '0'.repeat(40),
    subpath: subpath || undefined,
    excludePaths,
    links: options.links,
    skipDetectExclusions: options.detectExclusions === false,
    allowRefusedRepository: options.allowRefusedRepository,
  });

  const tree: Tree = new Map();
  const subpathPrefix = subpath ? `${subpath}/` : '';

  for (const [p, entry] of rawTree.entries()) {
    const norm = p.replace(/\\/g, '/').replace(/^\/+/, '');
    if (subpathPrefix && !norm.startsWith(subpathPrefix)) {
      continue;
    }
    const relPath = subpathPrefix ? norm.slice(subpathPrefix.length) : norm;

    let isExcluded = false;
    for (const exc of excludePaths) {
      const cleanExc = exc.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (relPath === cleanExc || relPath.startsWith(`${cleanExc}/`)) {
        isExcluded = true;
        break;
      }
    }
    if (!isExcluded) {
      tree.set(relPath, entry);
    }
  }

  return {
    tree,
    contentHash: importResult.contentHash,
    importResult,
  };
}
