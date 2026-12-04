import { execFile } from 'node:child_process';
import { needsShell, resolveOnPath } from './which';

/** The command that prints each runtime's version; only runtimes with a known binary are checked. */
const BINARIES: Record<string, { bin: string; args: string[] }> = {
  'claude-code': { bin: 'claude', args: ['--version'] },
  codex: { bin: 'codex', args: ['--version'] },
  opencode: { bin: 'opencode', args: ['--version'] },
  gemini: { bin: 'gemini', args: ['--version'] },
  hermes: { bin: 'hermes', args: ['--version'] },
  pi: { bin: 'pi', args: ['-v'] },
  cline: { bin: 'cline', args: ['-V'] },
  dsh: { bin: 'dsh', args: ['--version'] },
  devin: { bin: 'devin', args: ['--version'] },
  omp: { bin: 'omp', args: ['--version'] },
  qwen: { bin: 'qwen', args: ['--version'] },
  kilo: { bin: 'kilo', args: ['--version'] },
  zcode: { bin: 'zcode', args: ['--version'] },
  amp: { bin: 'amp', args: ['version'] },
  kiro: { bin: 'kiro-cli', args: ['--version'] },
};

/** The installed version of a runtime, or null when it is not installed or cannot be read. */
export function installedVersion(runtime: string): Promise<string | null> {
  const entry = BINARIES[runtime];
  if (!entry) return Promise.resolve(null);
  // PATH only, never the project directory: a planted binary in a cloned repository must not run.
  const path = resolveOnPath(entry.bin);
  if (!path) return Promise.resolve(null);
  const shell = needsShell(path);
  return new Promise((resolve) => {
    execFile(
      shell ? `"${path}"` : path,
      entry.args,
      { timeout: 3000, windowsHide: true, shell },
      (error, stdout) =>
        resolve(error ? null : (/\d+\.\d+\.\d+/.exec(String(stdout))?.[0] ?? null)),
    );
  });
}

const parts = (v: string) => v.split('.').map((n) => Number.parseInt(n, 10));

/** True when `installed` is a later version than `verified` (both `x.y.z`). */
export function isNewer(installed: string, verified: string): boolean {
  const a = parts(installed);
  const b = parts(verified);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}
