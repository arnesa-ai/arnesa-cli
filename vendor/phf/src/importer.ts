import { buildCompatReport } from './compat';

export class ImportRefusedError extends Error {
  readonly code = 'UPSTREAM_ERROR';
  constructor(message: string) {
    super(message);
    this.name = 'ImportRefusedError';
  }
}
import { detectComponents } from './component-detector';
import { detectExclusions, isRefusedRepository } from './exclusions';
import { detectFormatFromPaths } from './formats';
import { contentHash } from './hash';
import { detectRootLicense } from './license-detector';
import { buildManifest } from './manifest';
import type {
  BuildImportOptions,
  BuildImportResult,
  ComponentsSummary,
  ExcludedPath,
  Tree,
  TreeEntry,
  LinkRecord,
} from './types';

export function buildImport(rawTree: Tree, options: BuildImportOptions): BuildImportResult {
  if (options.repoUrl && !options.allowRefusedRepository && isRefusedRepository(options.repoUrl)) {
    throw new Error(`Repository ${options.repoUrl} is refused by policy`);
  }

  // 1. Check the licence files of every ancestor directory of the subpath (the root included)
  let ancestorLicense = undefined;
  if (options.subpath) {
    ancestorLicense = weakestAncestorLicense(rawTree, options.subpath);
  }

  // 2. Filter tree by subpath if specified
  let tree = rawTree;
  let filteredLinks: LinkRecord[] = [];
  if (options.subpath) {
    const cleanSubpath = options.subpath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const filteredTree: Tree = new Map();
    const prefix = `${cleanSubpath}/`;

    for (const [p, entry] of rawTree.entries()) {
      const norm = p.replace(/\\/g, '/').replace(/^\/+/, '');
      if (norm.startsWith(prefix)) {
        filteredTree.set(norm.slice(prefix.length), entry);
      }
    }
    tree = filteredTree;

    // Filter links: keep only those inside the subpath, abort if target escapes
    const rawLinks = options.links ?? [];
    for (const link of rawLinks) {
      const linkPath = link.path;
      const linkTarget = link.target;

      // Check if link path is inside the subpath
      if (linkPath.startsWith(prefix)) {
        const relLinkPath = linkPath.slice(prefix.length);
        // Check if target is inside the subpath
        if (linkTarget.startsWith(prefix)) {
          const relLinkTarget = linkTarget.slice(prefix.length);
          filteredLinks.push({ path: relLinkPath, target: relLinkTarget });
        } else {
          // Link inside subpath but target outside -> abort
          throw new ImportRefusedError(
            `Symbolic link target escapes the imported subpath: ${linkPath} -> ${linkTarget}`,
          );
        }
      }
      // Links outside the subpath are dropped (not part of the analysed tree)
    }
  } else {
    // No subpath: use all links as-is
    filteredLinks = options.links ?? [];
  }

  // 3. Detect exclusions (admin, policy, nested licenses). When
  // `skipDetectExclusions` is set the caller re-applies a stored exclusion list
  // over a smaller tree view than the import used, so detection must not run:
  // the excluded set is exactly `adminExcludes ?? excludePaths` and
  // `exclusions` is empty.
  let excludedPaths: Set<string>;
  let exclusions: ExcludedPath[];
  if (options.skipDetectExclusions) {
    excludedPaths = new Set(
      (options.adminExcludes ?? options.excludePaths ?? []).map((p) =>
        p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''),
      ),
    );
    exclusions = [];
  } else {
    const detected = detectExclusions(tree, {
      repoUrl: options.repoUrl,
      subpath: options.subpath,
      adminExcludes: options.adminExcludes ?? options.excludePaths,
    });
    excludedPaths = detected.excludedPaths;
    exclusions = detected.exclusions;
  }

  // 4. Detect root license of the current tree
  let licenseResult = detectRootLicense(tree);
  // If subpath import and ancestor was non-permissive, ancestor weakest class wins!
  if (ancestorLicense && ancestorLicense.license_class !== 'permissive') {
    licenseResult = ancestorLicense;
  }

  // 5. Detect components
  const { components, allComponents } = detectComponents(tree, excludedPaths);

  const totalComponents = allComponents.length;
  if (totalComponents === 0) {
    const err = new Error('no harness components found');
    (err as any).code = 'VALIDATION_ERROR';
    throw err;
  }

  // 6. Detect format
  const format = detectFormatFromPaths(Array.from(tree.keys()));

  // 7. Compute content hash
  const treeHash = contentHash(tree, excludedPaths, filteredLinks);

  // 8. Compatibility report
  const compatReport = buildCompatReport(allComponents);

  // 9. Extract author login from repoUrl
  let authorLogin = 'unknown';
  try {
    const u = options.repoUrl.replace(/\\/g, '/').replace(/\.git\/?$/, '');
    const parts = u.split('/');
    if (parts.length >= 2) {
      authorLogin = parts[parts.length - 2]!;
    }
  } catch {
    // ignore
  }

  // Check declared version from package.json or plugin.json
  const packageJson = tree.get('package.json');
  const pluginJson = tree.get('.claude-plugin/plugin.json') ?? tree.get('plugin.json');
  const readVersion = (e?: TreeEntry): string | undefined => {
    if (!e?.bytes) return undefined;
    try {
      const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: false }).decode(e.bytes)) as {
        version?: unknown;
      };
      if (typeof parsed?.version === 'string') return parsed.version;
    } catch {
      // ignore
    }
    return undefined;
  };
  const declaredVersion = readVersion(pluginJson) ?? readVersion(packageJson);

  // 10. Manifest
  const manifest = buildManifest({
    repoUrl: options.repoUrl,
    commit: options.commit,
    subpath: options.subpath,
    declaredVersion,
    authorLogin,
    licenseSpdx: licenseResult.license_spdx,
    components,
    tree,
    excluded: exclusions,
    format,
    links: filteredLinks.length > 0 ? filteredLinks : undefined,
  });

  // 11. Components summary
  const componentsSummary: ComponentsSummary = {
    rules: {
      count: components.rule.length,
      names: components.rule.map((c) => c.name),
    },
    skills: {
      count: components.skill.length,
      names: components.skill.map((c) => c.name),
    },
    subagents: {
      count: components.subagent.length,
      names: components.subagent.map((c) => c.name),
    },
    commands: {
      count: components.command.length,
      names: components.command.map((c) => c.name),
    },
    hooks: {
      count: components.hook.length,
      names: components.hook.map((c) => c.name),
    },
    mcp: {
      count: components.mcp.length,
      names: components.mcp.map((c) => c.name),
    },
    lsp: {
      count: components.lsp.length,
      names: components.lsp.map((c) => c.name),
    },
    total: totalComponents,
  };

  return {
    format,
    manifest,
    componentsSummary,
    compatReport,
    license: licenseResult,
    contentHash: treeHash,
  };
}

/** Licence files directly inside each directory above the subpath; the weakest non-permissive result wins. */
function weakestAncestorLicense(rawTree: Tree, subpath: string) {
  const segments = subpath
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .split('/');
  let weakest: ReturnType<typeof detectRootLicense> | undefined;
  for (let depth = 0; depth < segments.length; depth++) {
    const dir = segments.slice(0, depth).join('/');
    const prefix = dir === '' ? '' : `${dir}/`;
    const level: Tree = new Map();
    for (const [p, entry] of rawTree.entries()) {
      if (p.startsWith(prefix) && !p.slice(prefix.length).includes('/')) {
        level.set(p.slice(prefix.length), entry);
      }
    }
    const res = detectRootLicense(level);
    if (res.license_class !== 'permissive' && res.license_class !== 'missing') {
      if (!weakest || weakest.license_class === 'restricted') weakest = res;
    }
  }
  return weakest;
}

/**
 * Importer version. MUST change whenever the content-hash function or the file
 * selection that feeds it changes, because a published harness card descriptor
 * carries it and an older CLI refuses with CLIENT_OUTDATED.
 */
export const IMPORTER_VERSION = 1;
