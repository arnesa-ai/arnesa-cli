import { sanitizeName } from './sanitizer';
import type {
  Component,
  ComponentKind,
  ExcludedPath,
  PhfManifest,
  Tree,
  LinkRecord,
} from './types';

const SEMVER_REGEX =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

export interface BuildManifestOptions {
  repoUrl: string;
  commit: string;
  subpath?: string;
  declaredVersion?: string;
  authorLogin: string;
  licenseSpdx: string | null;
  components: Record<ComponentKind, Component[]>;
  tree: Tree;
  excluded: ExcludedPath[];
  format: string;
  links?: LinkRecord[];
}

export function buildManifest(opts: BuildManifestOptions): PhfManifest {
  // 1. Version label
  let version = opts.commit.slice(0, 7);
  if (
    opts.declaredVersion &&
    opts.declaredVersion.length <= 64 &&
    SEMVER_REGEX.test(opts.declaredVersion)
  ) {
    version = opts.declaredVersion;
  }

  // 2. Name
  let repoName = 'harness';
  try {
    const parts = opts.repoUrl
      .replace(/\\/g, '/')
      .replace(/\.git\/?$/, '')
      .split('/');
    if (parts.length >= 2) {
      repoName = parts[parts.length - 1]!;
      if (opts.subpath) {
        const subParts = opts.subpath.split('/');
        repoName = `${repoName}-${subParts[subParts.length - 1]}`;
      }
    }
  } catch {
    // fallback
  }

  // 3. Evals missing check (evals/tasks*)
  let evalsMissing = true;
  for (const p of opts.tree.keys()) {
    if (p === 'evals/tasks' || p.startsWith('evals/tasks/')) {
      evalsMissing = false;
      break;
    }
  }

  // 4. Archive differs from clone check (.gitattributes with export-ignore or export-subst)
  let archiveDiffersFromClone = false;
  const gitattributes = opts.tree.get('.gitattributes');
  if (gitattributes && gitattributes.bytes) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(gitattributes.bytes);
    if (/export-ignore|export-subst/i.test(text)) {
      archiveDiffersFromClone = true;
    }
  }

  // 5. Target runtimes
  const targetRuntimes: string[] = [];
  if (opts.format === 'claude-plugin' || opts.format === 'claude-project') {
    targetRuntimes.push('claude-code');
  } else if (opts.format === 'opencode-project') {
    targetRuntimes.push('opencode');
  } else {
    targetRuntimes.push('claude-code');
    targetRuntimes.push('opencode');
  }

  return {
    schema_version: '0.1.0',
    name: sanitizeName(repoName),
    version,
    author: sanitizeName(opts.authorLogin),
    license: opts.licenseSpdx,
    tier: 'community',
    price: 0,
    modality: 'code',
    target_runtimes: targetRuntimes,
    components: opts.components,
    evals_missing: evalsMissing,
    archive_differs_from_clone: archiveDiffersFromClone ? true : undefined,
    import: {
      repo_url: opts.repoUrl,
      subpath: opts.subpath,
      commit: opts.commit,
      excluded: opts.excluded,
    },
    ...(opts.links && opts.links.length > 0 ? { links: opts.links } : {}),
  };
}
