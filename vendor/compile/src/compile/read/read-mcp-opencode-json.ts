import { readJsonServers, remoteServer, stdioServer } from './mcp-shared';
import type { ServerParser } from './mcp-shared';
import type { Reader } from './types';

// opencode and kilo: local {command: [cmd, ...args], environment?}, remote {url, headers?}.
const parseOpencodeServer: ServerParser = (raw) => {
  if (raw.type === 'remote') return remoteServer(raw, 'http', { used: ['type'] });
  if (raw.type !== 'local') return { problem: 'type must be local or remote' };
  const argv = raw.command;
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((x) => typeof x === 'string')) {
    return { problem: 'command must be a non-empty array of strings' };
  }
  const [command, ...args] = argv;
  const parsed = stdioServer(
    { command, ...(args.length > 0 ? { args } : {}), environment: raw.environment },
    'environment',
  );
  return 'problem' in parsed
    ? parsed
    : { ...parsed, used: [...parsed.used.filter((k) => k !== 'args'), 'type'] };
};

export const readMcpOpencodeJson: Reader = (entry, files, ctx) =>
  readJsonServers(entry, files, ctx, parseOpencodeServer);
