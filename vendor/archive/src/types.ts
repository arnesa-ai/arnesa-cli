import type { Tree } from '@arnesa/phf';

export type FilePredicate = (path: string, mode: number) => boolean;

export interface FetchTreeOptions {
  predicate?: FilePredicate;
  keep?: FilePredicate;
  maxKeptFiles?: number;
  /** The resolved commit SHA, used to validate the PAX global header comment. */
  sha?: string;
}

/**
 * A symbolic link kept as a record only (never followed on disk). `path` is the
 * link path relative to the repository root and `target` is its resolved target,
 * relative to the repository root, after the importer checked it stays inside the
 * analysed tree (catalog spec "The archive is read as hostile data", delta).
 */
export interface LinkRecord {
  path: string;
  target: string;
}

export interface FetchTreeResult {
  tree: Tree;
  archiveDiffersFromClone: boolean;
  truncated?: boolean;
  /** Present only when the archive holds at least one accepted in-repo link. */
  links?: LinkRecord[];
}

export class UpstreamError extends Error {
  code = 'UPSTREAM_ERROR';
  remainingLimit?: number;
  status?: number;

  constructor(message: string, remainingLimit?: number, status?: number) {
    super(message);
    this.name = 'UpstreamError';
    this.remainingLimit = remainingLimit;
    this.status = status;
  }
}

export class ValidationError extends Error {
  code = 'VALIDATION_ERROR';

  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}
