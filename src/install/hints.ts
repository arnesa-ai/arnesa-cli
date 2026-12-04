import { messages } from '../messages';

/**
 * One short post-install hint per runtime. Printed after a successful install (files written) and
 * carried as `hint` in the `--json` document. A runtime with no entry here prints nothing; nothing
 * is printed when the install wrote no files. Keyed by runtime id; the install path checks the id.
 */
export const INSTALL_HINTS: Readonly<Record<string, string>> = {
  amp: messages.hintAmp,
  qwen: messages.hintQwen,
  kiro: messages.hintKiro,
  pi: messages.hintPi,
  zcode: messages.hintZcode,
  omp: messages.hintOmp,
  dsh: messages.hintDsh,
  hermes: messages.hintHermes,
};

/** The post-install hint for a runtime, or null when there is none. */
export function hintFor(runtime: string): string | null {
  return INSTALL_HINTS[runtime] ?? null;
}
