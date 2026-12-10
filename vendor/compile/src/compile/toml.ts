// Parses TOML using smol-toml. On failure it throws a fixed message with line and column only;
// the parser's own message is never surfaced because it echoes source lines (which may hold secrets).
import { parse, TomlError } from 'smol-toml';

export function parseToml(bytes: Uint8Array, path: string): Record<string, unknown> {
  const text = new TextDecoder('utf-8').decode(bytes);
  try {
    const result = parse(text);
    if (result === null || typeof result !== 'object' || Array.isArray(result)) {
      throw new Error(`Could not parse TOML file ${path}: the document is not a table`);
    }
    return result as Record<string, unknown>;
  } catch (error) {
    if (error instanceof TomlError) {
      throw new Error(
        `Could not parse TOML file ${path}: line ${error.line}, column ${error.column}`,
      );
    }
    throw new Error(`Could not parse TOML file ${path}`);
  }
}
