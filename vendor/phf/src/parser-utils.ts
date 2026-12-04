import YAML from 'yaml';
import type { ParseProblem } from './types';

const MAX_FRONTMATTER_BYTES = 16 * 1024; // 16 KB
const MAX_JSON_BYTES = 256 * 1024; // 256 KB

/**
 * Strips comments from JSONC (both // and /* *\/) without using eval or regex vulnerabilities.
 */
export function stripJsonComments(input: string): string {
  let output = '';
  let inString = false;
  let inSingleComment = false;
  let inMultiComment = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    const next = input[i + 1];

    if (inSingleComment) {
      if (char === '\n' || char === '\r') {
        inSingleComment = false;
        output += char;
      }
      continue;
    }

    if (inMultiComment) {
      if (char === '*' && next === '/') {
        inMultiComment = false;
        i++; // skip /
      } else if (char === '\n') {
        output += '\n'; // preserve line numbers
      }
      continue;
    }

    if (inString) {
      output += char;
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    // Not in string or comment
    if (char === '"') {
      inString = true;
      output += char;
    } else if (char === '/' && next === '/') {
      inSingleComment = true;
      i++; // skip /
    } else if (char === '/' && next === '*') {
      inMultiComment = true;
      i++; // skip *
    } else {
      output += char;
    }
  }

  return output;
}

/**
 * Extracts and parses YAML frontmatter between the first two `---` markers.
 * Max 16 KB, YAML core schema, maxAliasCount: 0.
 * Errors return code and line only.
 */
export function parseYamlFrontmatter(
  text: string,
  filePath: string,
): { data: Record<string, unknown> | null; problem?: ParseProblem } {
  // Frontmatter must start at line 1
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('---')) {
    return { data: null };
  }

  // Cap to 16 KB
  const head = text.slice(0, MAX_FRONTMATTER_BYTES);
  const lines = head.split(/\r?\n/);

  if (lines[0]?.trim() !== '---') {
    return { data: null };
  }

  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i]?.trim() === '---') {
      endIdx = i;
      break;
    }
  }

  if (endIdx === -1) {
    return {
      data: null,
      problem: {
        path: filePath,
        code: 'UNTERMINATED_FRONTMATTER',
        line: 1,
      },
    };
  }

  const yamlText = lines.slice(1, endIdx).join('\n');

  try {
    const parsed = YAML.parse(yamlText, {
      schema: 'core',
      maxAliasCount: 0,
      customTags: [],
    }) as unknown;

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      // Remove __proto__ key if present
      const cleanData: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (k !== '__proto__') {
          cleanData[k] = v;
        }
      }
      return { data: cleanData };
    }
    return { data: null };
  } catch (err: any) {
    let line: number | undefined;
    if (err && typeof err === 'object') {
      if (err.linePos && Array.isArray(err.linePos) && err.linePos[0]?.line) {
        line = err.linePos[0].line + 1; // offset by 1 for opening ---
      } else if (typeof err.line === 'number') {
        line = err.line + 1;
      }
    }
    return {
      data: null,
      problem: {
        path: filePath,
        code: 'INVALID_YAML_FRONTMATTER',
        line: line ?? 2,
      },
    };
  }
}

/**
 * Safely parses a JSON file (or JSONC) under 256 KB.
 * Errors return code and line only.
 */
export function parseJsonSafe(
  bytes: Uint8Array,
  filePath: string,
  isJsonc = false,
): { data: any; problem?: ParseProblem } {
  if (bytes.length > MAX_JSON_BYTES) {
    return {
      data: null,
      problem: {
        path: filePath,
        code: 'JSON_SIZE_EXCEEDED',
        line: 1,
      },
    };
  }

  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const toParse = isJsonc ? stripJsonComments(text) : text;

  try {
    const parsed = JSON.parse(toParse);
    return { data: parsed };
  } catch {
    return {
      data: null,
      problem: {
        path: filePath,
        code: 'INVALID_JSON',
        line: 1,
      },
    };
  }
}
