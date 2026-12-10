import type { Component } from '@arnesa/phf';
import type { Notice, TableEntry } from '../types';

export type ProjectFiles = ReadonlyMap<string, { bytes: Uint8Array; executable?: boolean }>;

/** What a reader gets beyond the files: the secret patterns of the caller (the CLI redaction list), passed in as data. */
export interface ReadContext {
  secretPatterns: readonly RegExp[];
}

export type Reader = (
  entry: TableEntry,
  files: ProjectFiles,
  ctx?: ReadContext,
) => { files: Map<string, { bytes: Uint8Array; executable?: boolean }>; notices: Notice[] };

export interface ReadProjectResult {
  tree: Map<string, { bytes: Uint8Array; executable?: boolean }>;
  components: Component[];
  notices: Notice[];
  contentHash: string;
}
