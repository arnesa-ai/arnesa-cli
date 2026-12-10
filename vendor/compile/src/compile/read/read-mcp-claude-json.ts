import { readJsonServers, remoteServer, stdioServer } from './mcp-shared';
import type { ServerParser } from './mcp-shared';
import type { Reader } from './types';

// Claude shape: stdio has no `type` (or "stdio"), remote has type http/streamable-http/sse.
export const parseClaudeServer: ServerParser = (raw) => {
  const type = raw.type;
  if (type === undefined || type === 'stdio') {
    const parsed = stdioServer(raw);
    return 'problem' in parsed || type === undefined
      ? parsed
      : { ...parsed, used: [...parsed.used, 'type'] };
  }
  if (type === 'http' || type === 'streamable-http')
    return remoteServer(raw, 'http', { used: ['type'] });
  if (type === 'sse') return remoteServer(raw, 'sse', { used: ['type'] });
  return { problem: 'type is not a known transport' };
};

export const readMcpClaudeJson: Reader = (entry, files, ctx) =>
  readJsonServers(entry, files, ctx, parseClaudeServer);
