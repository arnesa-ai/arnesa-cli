import { readJsonServers, remoteServer, stdioServer } from './mcp-shared';
import type { ServerParser } from './mcp-shared';
import type { Reader } from './types';

// Z Code: {servers: {name: {type: "stdio"|"http"|"sse", ...}}} under the table key.
const parseZcodeServer: ServerParser = (raw) => {
  const type = raw.type;
  if (type === 'stdio') {
    const parsed = stdioServer(raw);
    return 'problem' in parsed ? parsed : { ...parsed, used: [...parsed.used, 'type'] };
  }
  if (type === 'http' || type === 'sse') return remoteServer(raw, type, { used: ['type'] });
  return { problem: 'type must be stdio, http or sse' };
};

export const readMcpZcodeJson: Reader = (entry, files, ctx) =>
  readJsonServers(entry, files, ctx, parseZcodeServer, (doc, key) => {
    const block = doc[key];
    return typeof block === 'object' && block !== null
      ? (block as Record<string, unknown>).servers
      : undefined;
  });
