import { readJsonServers, remoteServer, stdioServer } from './mcp-shared';
import type { ServerParser } from './mcp-shared';
import type { Reader } from './types';

// Devin: stdio as usual, remote {url, transport: "http"|"sse", headers?}.
const parseDevinServer: ServerParser = (raw) => {
  if ('command' in raw) return stdioServer(raw);
  const transport = raw.transport;
  if (transport !== 'http' && transport !== 'sse')
    return { problem: 'transport must be http or sse' };
  return remoteServer(raw, transport, { used: ['transport'] });
};

export const readMcpDevinJson: Reader = (entry, files, ctx) =>
  readJsonServers(entry, files, ctx, parseDevinServer);
