import { readTomlServers, remoteServer, stdioServer } from './mcp-shared';
import type { ServerParser } from './mcp-shared';
import type { Reader } from './types';

// Codex: [mcp_servers.<name>] with command/args/env (a table) or url/http_headers (a table).
const parseCodexServer: ServerParser = (raw) =>
  'command' in raw ? stdioServer(raw) : remoteServer(raw, 'http', { headersKey: 'http_headers' });

export const readMcpCodexToml: Reader = (entry, files, ctx) =>
  readTomlServers(entry, files, ctx, parseCodexServer);
