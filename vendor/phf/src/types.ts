import { z } from 'zod';

export type TreeEntry =
  | { bytes: Uint8Array; executable: boolean; hash?: string; omitted?: OmittedReason }
  | { hash: string; executable: boolean; bytes?: Uint8Array; omitted?: OmittedReason };

/**
 * Why the archive reader kept the entry's hash but dropped its bytes. A reader
 * that hits a cap must say so: an entry silently missing its bytes disappears
 * from the scan report instead of being reported as unscanned (R0-04, security
 * review F2).
 */
export type OmittedReason = 'too_large' | 'too_many_files';

export type Tree = Map<string, TreeEntry>;

export const ComponentKindSchema = z.enum([
  'rule',
  'skill',
  'subagent',
  'command',
  'hook',
  'mcp',
  'lsp',
]);
export type ComponentKind = z.infer<typeof ComponentKindSchema>;

export const HookKindSchema = z.enum(['command', 'prompt', 'http']);
export type HookKind = z.infer<typeof HookKindSchema>;

export const McpTransportSchema = z.enum(['stdio', 'http', 'sse']);
export type McpTransport = z.infer<typeof McpTransportSchema>;

export const ParseProblemSchema = z.object({
  path: z.string(),
  code: z.string(),
  line: z.number().int().positive().optional(),
});
export type ParseProblem = z.infer<typeof ParseProblemSchema>;

export const ComponentSchema = z.object({
  kind: ComponentKindSchema,
  name: z.string(),
  path: z.string(),
  description: z.string().optional(),
  sourceFormat: z.string().optional(),
  // For hooks
  event: z.string().optional(),
  hookKind: HookKindSchema.optional(),
  // For MCP
  transport: McpTransportSchema.optional(),
  host: z.string().optional(),
  envKeys: z.array(z.string()).optional(),
  // For LSP
  languages: z.array(z.string()).optional(),
  extensions: z.array(z.string()).optional(),
  parseProblem: ParseProblemSchema.optional(),
});
export type Component = z.infer<typeof ComponentSchema>;

export const LicenseClassSchema = z.enum([
  'permissive',
  'restricted',
  'unrecognised',
  'missing',
  'declared',
]);
export type LicenseClass = z.infer<typeof LicenseClassSchema>;

export const LicenseSourceSchema = z.enum(['file', 'declared']);
export type LicenseSource = z.infer<typeof LicenseSourceSchema>;

/**
 * One licence file the importer read: its path relative to the repository root, the SHA-256 of the
 * bytes read, and the detected SPDX value or `NOASSERTION`. The list is kept in examination order
 * (the weakest-class rule's order) as catalog evidence; no licence text is stored (design.md
 * decision 5).
 */
export const LicenseFileSchema = z.object({
  path: z.string(),
  sha256: z.string(),
  spdx: z.string(),
});
export type LicenseFile = z.infer<typeof LicenseFileSchema>;

export const LicenseDetectionResultSchema = z.object({
  license_spdx: z.string().nullable(),
  license_class: LicenseClassSchema,
  license_source: LicenseSourceSchema.nullable(),
  license_file_hash: z.string().nullable(),
  license_files: z.array(LicenseFileSchema),
  flag: z.string().nullable(),
});
export type LicenseDetectionResult = z.infer<typeof LicenseDetectionResultSchema>;

export const CompatLevelSchema = z.enum(['native', 'emulated', 'unsupported']);
export type CompatLevel = z.infer<typeof CompatLevelSchema>;

export const CompatItemSchema = z.object({
  component: z.object({
    kind: ComponentKindSchema,
    name: z.string(),
    path: z.string(),
  }),
  level: CompatLevelSchema,
  reason: z.string().optional(),
  canonicalEvent: z.string().optional(),
});
export type CompatItem = z.infer<typeof CompatItemSchema>;

export const CompatReportSchema = z.object({
  items: z.array(CompatItemSchema),
  summary: z.object({
    native: z.number().int().nonnegative(),
    emulated: z.number().int().nonnegative(),
    unsupported: z.number().int().nonnegative(),
  }),
  has_unsupported: z.boolean(),
});
export type CompatReport = z.infer<typeof CompatReportSchema>;

export const ExcludedPathSchema = z.object({
  path: z.string(),
  reason: z.string(),
});
export type ExcludedPath = z.infer<typeof ExcludedPathSchema>;

export const LinkRecordSchema = z.object({
  path: z.string(),
  target: z.string(),
});
export type LinkRecord = z.infer<typeof LinkRecordSchema>;

export const PhfManifestSchema = z.object({
  schema_version: z.literal('0.1.0'),
  name: z.string(),
  version: z.string(),
  author: z.string(),
  license: z.string().nullable(),
  tier: z.literal('community'),
  price: z.literal(0),
  modality: z.literal('code'),
  target_runtimes: z.array(z.string()),
  components: z.record(ComponentKindSchema, z.array(ComponentSchema)),
  evals_missing: z.boolean(),
  archive_differs_from_clone: z.boolean().optional(),
  import: z.object({
    repo_url: z.string(),
    subpath: z.string().optional(),
    commit: z.string(),
    excluded: z.array(ExcludedPathSchema),
    /** `author_source`: imported as a card (BP D67); stores no component description or excerpt. */
    delivery: z.literal('author_source').optional(),
  }),
  links: z.array(LinkRecordSchema).optional(),
});
export type PhfManifest = z.infer<typeof PhfManifestSchema>;

export interface ComponentsSummary {
  rules: { count: number; names: string[] };
  skills: { count: number; names: string[] };
  subagents: { count: number; names: string[] };
  commands: { count: number; names: string[] };
  hooks: { count: number; names: string[] };
  mcp: { count: number; names: string[] };
  lsp: { count: number; names: string[] };
  total: number;
}

export interface BuildImportResult {
  format: string;
  manifest: PhfManifest;
  componentsSummary: ComponentsSummary;
  compatReport: CompatReport;
  license: LicenseDetectionResult;
  contentHash: string;
}

export interface BuildImportOptions {
  repoUrl: string;
  commit: string;
  subpath?: string;
  excludePaths?: string[];
  slug?: string;
  adminExcludes?: string[];
  links?: LinkRecord[];
  /** When true, `buildImport` does not re-run `detectExclusions`; the excluded
   * set is exactly `adminExcludes ?? excludePaths` (the stored list) and
   * `exclusions` is an empty list. Default (absent/false) keeps detecting. */
  skipDetectExclusions?: boolean;
  /** A card stores no content, so the excluded-repository policy (no mirroring) does not apply (BP D67). */
  allowRefusedRepository?: boolean;
}
