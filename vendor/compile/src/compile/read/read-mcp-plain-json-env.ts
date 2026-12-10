import { parsePlainServer } from './read-mcp-plain-json';
import { readJsonServers } from './mcp-shared';
import type { Reader } from './types';

// Same shape as mcp-plain-json; only the literal top-level key differs (it comes from the table entry).
export const readMcpPlainJsonEnv: Reader = (entry, files, ctx) =>
  readJsonServers(entry, files, ctx, parsePlainServer);
