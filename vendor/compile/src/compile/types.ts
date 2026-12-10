import { z } from 'zod';
import type { Component } from '@arnesa/phf';
import { NARROWING_FIELDS } from './narrowing-fields';

export const COMPONENT_KINDS = [
  'rule',
  'skill',
  'subagent',
  'command',
  'hook',
  'mcp',
  'lsp',
] as const;
export type ComponentKind = (typeof COMPONENT_KINDS)[number];

export const WRITE_MODES = ['create', 'merge-json', 'block'] as const;
export type WriteMode = (typeof WRITE_MODES)[number];

/** One row of an adapter table: where a component kind goes in a runtime and how it is written. */
export const TableEntrySchema = z.strictObject({
  kind: z.enum(COMPONENT_KINDS),
  /** `verified`: the layout was read in the runtime's own documentation. `unverified` is never written. `absent`: the runtime documents no project-level form for this kind. */
  status: z.enum(['verified', 'unverified', 'absent']),
  mode: z.enum(WRITE_MODES).optional(),
  /** Destination template with `{name}` and `{slug}`; a directory template ends with `/`. */
  path: z.string().min(1).optional(),
  /** Name of a generic transform in the engine's registry. */
  format: z.string().min(1).optional(),
  /** Source-only paths read when this runtime is the migrate source, never written by install. */
  readFrom: z.array(z.string().min(1)).optional(),
  /** Narrowing frontmatter keys (NARROWING_FIELDS) the format reads with Claude Code's meaning; absent means no mapped equivalent. */
  narrowingFields: z.array(z.enum(NARROWING_FIELDS)).optional(),
  /** JSON key path for `merge-json` entries. */
  key: z.string().min(1).optional(),
  /** Comment syntax of a `block` entry. */
  comment: z.enum(['html', 'hash']).optional(),
  /** Documentation page the layout was read from. */
  source: z.string().url().optional(),
  note: z.string().optional(),
  /** Argument syntax for command-md: token to replace $ARGUMENTS, and whether positional params ($1..$9) are allowed. */
  argSyntax: z.strictObject({ token: z.string().nullable(), positional: z.boolean() }).optional(),
});
export type TableEntry = z.infer<typeof TableEntrySchema>;

export const AdapterTableSchema = z.strictObject({
  runtime: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  /** Bumped whenever the table changes; part of the cache key and of the `manifestHash`. */
  adapterVersion: z.number().int().min(1),
  verifiedVersion: z.string().nullable(),
  checkedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  entries: z.array(TableEntrySchema).min(1),
});
export type AdapterTable = z.infer<typeof AdapterTableSchema>;

export interface CompileSource {
  slug: string;
  name: string;
  sourceUrl: string;
  commit: string;
  spdx: string | null;
  author: string;
  contentHash: string;
  tree: ReadonlyMap<string, { bytes?: Uint8Array; executable?: boolean }>;
  components: readonly Component[];
  local?: boolean;
}

/** A command that starts a process and therefore needs its own confirmation in the CLI. */
export interface Gate {
  id: string;
  commands: string[];
}

interface ItemBase {
  /** Component kind this item came from, or `license`. */
  kind: ComponentKind | 'license';
  component: string | null;
  path: string;
  sha256: string;
  gate?: Gate;
}

export type OutputItem =
  | (ItemBase & { mode: 'create'; bytes: Uint8Array; executable: boolean })
  | (ItemBase & { mode: 'block'; blockId: string; comment: 'html' | 'hash'; text: string })
  | (ItemBase & {
      mode: 'merge-json';
      key: string;
      value: Record<string, unknown>;
      entryDepth?: number;
    });

export interface Notice {
  kind: ComponentKind | 'license';
  component: string | null;
  code:
    | 'UNVERIFIED_DESTINATION'
    | 'NOT_CONVERTIBLE'
    | 'INVALID_NAME'
    | 'PARSE_PROBLEM'
    | 'INTERPOLATION_UNVERIFIED'
    | 'SECRET_VALUE';
  message: string;
}

export type CompileFailure = { error: 'TOO_LARGE'; message: string };

export interface CompileResult {
  runtime: string;
  adapterVersion: number;
  items: OutputItem[];
  notices: Notice[];
  manifestHash: string;
}

export const COMPILE_CAPS = {
  maxFiles: 200,
  maxFileBytes: 256 * 1024,
  maxTotalBytes: 1024 * 1024,
} as const;
