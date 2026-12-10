import { z } from 'zod';
import { COMPONENT_KINDS, type OutputItem } from './types';

/**
 * The JSON form of a compile result: what `local_compile_cache` stores and what the route sends. The
 * CLI parses the same schema (group 7), so a change here is a change to the wire contract.
 */
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const Gate = z.strictObject({ id: z.string().min(1), commands: z.array(z.string()).min(1) });
const Base = {
  kind: z.enum([...COMPONENT_KINDS, 'license']),
  component: z.string().nullable(),
  path: z.string().min(1).max(240),
  sha256: Sha256,
  gate: Gate.optional(),
};

export const WireItemSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    ...Base,
    mode: z.literal('create'),
    executable: z.boolean(),
    encoding: z.enum(['utf8', 'base64']),
    content: z.string(),
  }),
  z.strictObject({
    ...Base,
    mode: z.literal('block'),
    blockId: z.string().min(1),
    comment: z.enum(['html', 'hash']),
    text: z.string(),
  }),
  z.strictObject({
    ...Base,
    mode: z.literal('merge-json'),
    key: z.string().min(1),
    value: z.record(z.string(), z.unknown()),
    entryDepth: z.number().int().positive().optional(),
  }),
]);
export type WireItem = z.infer<typeof WireItemSchema>;

export const WireNoticeSchema = z.strictObject({
  kind: z.enum([...COMPONENT_KINDS, 'license']),
  component: z.string().nullable(),
  code: z.enum([
    'UNVERIFIED_DESTINATION',
    'NOT_CONVERTIBLE',
    'INVALID_NAME',
    'PARSE_PROBLEM',
    'INTERPOLATION_UNVERIFIED',
    'SECRET_VALUE',
  ]),
  message: z.string(),
});

/** What the cache keeps per runtime: a result, or the marker that this runtime is over the caps. */
export const CachedCompileSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    adapterVersion: z.number().int().min(1),
    manifestHash: Sha256,
    files: z.array(WireItemSchema),
    notices: z.array(WireNoticeSchema),
  }),
  z.strictObject({ ok: z.literal(false), error: z.literal('TOO_LARGE'), message: z.string() }),
]);
export type CachedCompile = z.infer<typeof CachedCompileSchema>;

const isUtf8 = (bytes: Uint8Array): boolean => {
  try {
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
};

/**
 * Text goes out as `utf8` only when it survives the jsonb column: a NUL byte is valid UTF-8, but
 * PostgreSQL rejects `\u0000` inside jsonb, so bytes holding one are sent as base64. The CLI
 * decodes both encodings back to the same bytes, so the round-trip is exact either way.
 */
const isText = (bytes: Uint8Array): boolean => !bytes.includes(0) && isUtf8(bytes);

export function toWire(item: OutputItem): WireItem {
  const { gate, ...rest } = item;
  const common = {
    kind: rest.kind,
    component: rest.component,
    path: rest.path,
    sha256: rest.sha256,
  };
  const withGate = gate ? { gate } : {};
  if (rest.mode === 'create') {
    const text = isText(rest.bytes);
    return {
      ...common,
      ...withGate,
      mode: 'create',
      executable: rest.executable,
      encoding: text ? 'utf8' : 'base64',
      content: text
        ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(rest.bytes)
        : Buffer.from(rest.bytes).toString('base64'),
    };
  }
  if (rest.mode === 'block') {
    return {
      ...common,
      ...withGate,
      mode: 'block',
      blockId: rest.blockId,
      comment: rest.comment,
      text: rest.text,
    };
  }
  return {
    ...common,
    ...withGate,
    mode: 'merge-json',
    key: rest.key,
    value: rest.value,
    ...(rest.entryDepth !== undefined ? { entryDepth: rest.entryDepth } : {}),
  };
}

/** The body of `POST /api/v1/local/compile`. */
export const CompileRequestSchema = z.strictObject({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  runtime: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  cliVersion: z.string().max(32).optional(),
});
