/**
 * The part of the CLI package the web app runs on the server: the MCP over HTTP handler, its
 * tools and the redaction helper. It is a separate entry so the web bundle does not carry the
 * whole client (terminal commands, keychain, the stdio server and its project-root checks).
 */
export * from './mcp/protocol';
export * from './mcp/tools';
export * from './mcp/redact';
export * from './mcp/http';
