import { readJsonServers, remoteServer, stdioServer } from './mcp-shared';
import type { ServerParser } from './mcp-shared';
import type { Reader } from './types';

// Qwen: http is {httpUrl, headers?}, sse is {url, headers?}.
const parseQwenServer: ServerParser = (raw) => {
  if ('command' in raw) return stdioServer(raw);
  if ('httpUrl' in raw) return remoteServer(raw, 'http', { urlKey: 'httpUrl' });
  return remoteServer(raw, 'sse');
};

export const readMcpQwenJson: Reader = (entry, files, ctx) =>
  readJsonServers(entry, files, ctx, parseQwenServer);
