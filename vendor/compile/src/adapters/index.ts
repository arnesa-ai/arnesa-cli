import { loadTable } from '../compile/engine';
import type { AdapterTable } from '../compile/types';
import { amp } from './amp';
import { antigravity } from './antigravity';
import { baseline } from './baseline';
import { claudeCode } from './claude-code';
import { cline } from './cline';
import { codex } from './codex';
import { copilot } from './copilot';
import { cursor } from './cursor';
import { devin } from './devin';
import { dsh } from './dsh';
import { gemini } from './gemini';
import { hermes } from './hermes';
import { kilo } from './kilo';
import { kiro } from './kiro';
import { omp } from './omp';
import { opencode } from './opencode';
import { pi } from './pi';
import { qwen } from './qwen';
import { zcode } from './zcode';

/** Every adapter table, validated once. Adding a runtime is adding a table here, never engine code. */
export const ADAPTER_TABLES: readonly AdapterTable[] = [
  claudeCode,
  codex,
  opencode,
  antigravity,
  copilot,
  cursor,
  gemini,
  hermes,
  pi,
  cline,
  dsh,
  devin,
  omp,
  qwen,
  kilo,
  zcode,
  amp,
  kiro,
  baseline,
].map(loadTable);

/** The table of a runtime, or the baseline for any runtime without its own. */
export const adapterFor = (runtime: string): AdapterTable =>
  ADAPTER_TABLES.find((t) => t.runtime === runtime) ??
  (ADAPTER_TABLES.find((t) => t.runtime === 'baseline') as AdapterTable);
