import { readJsonServers, remoteServer, stdioServer } from './mcp-shared';
import type { ServerParser } from './mcp-shared';
import type { Reader } from './types';

// Plain shape (kiro, pi, amp): stdio {command,args?,env?}, http {url,headers?} without a type.
export const parsePlainServer: ServerParser = (raw) =>
  'command' in raw ? stdioServer(raw) : remoteServer(raw, 'http');

export const readMcpPlainJson: Reader = (entry, files, ctx) =>
  readJsonServers(entry, files, ctx, parsePlainServer);
