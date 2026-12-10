// Secret classification for migrated MCP servers and hook handlers (design D6).
// The value patterns of the CLI redaction function are passed in as data, so this package keeps no CLI dependency.
// Every pattern here is bounded (no unbounded run that can be retried from each start), and a long value is scanned
// in fixed windows, so a hostile 256 KiB string costs linear time.

/** A key or flag name that marks its value as a secret (spec: "A secret is never copied ..."). */
const SECRET_NAME =
  /token|secret|key|password|passwd|credential|auth|bearer|cookie|session|dsn|connection/i;

/** `scheme://user:password@host` for any scheme. */
const CONNECTION_PASSWORD = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^:\s/@]{1,256}:[^@\s]{1,256}@/i;
/** `scheme://user@host`: a user part alone can be a token. */
const URL_USERINFO = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s/@?#]{1,256}@/i;
/** A query parameter whose name is captured and whose value is not empty. */
const QUERY_PARAM = /[?&]([^=&#\s]{1,64})=[^&#\s]/g;
/** A `${NAME}` reference: the only form that exempts a value from the name rule. */
const BRACED_REFERENCE = /\$\{[A-Za-z_][A-Za-z0-9_]*\}/g;
/** A bare `$NAME` reference. */
const BARE_REFERENCE = /\$[A-Za-z_][A-Za-z0-9_]*/g;
/** What may stay around a bare reference: an optional scheme word, separators and spaces, no secret text. */
const SCAFFOLDING = /^(?:(?:Bearer|Basic|Token)(?=\s))?[\s:,;=/._-]*$/i;
/** A long path segment made of token characters that holds both letters and digits. */
const TOKEN_SEGMENT = /^(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}$/;

const WINDOW = 8192;
const OVERLAP = 1024;

const matches = (re: RegExp, text: string): boolean => {
  re.lastIndex = 0;
  const hit = re.test(text);
  re.lastIndex = 0;
  return hit;
};

/** True when `test` holds for the text or, when it is long, for one of its overlapping windows. */
function anyWindow(text: string, test: (window: string) => boolean): boolean {
  if (text.length <= WINDOW) return test(text);
  for (let i = 0; i < text.length; i += WINDOW - OVERLAP) {
    if (test(text.slice(i, i + WINDOW))) return true;
  }
  return false;
}

function urlHoldsSecret(text: string): boolean {
  if (matches(URL_USERINFO, text)) return true;
  for (const m of text.matchAll(QUERY_PARAM)) {
    if (SECRET_NAME.test(m[1] ?? '')) return true;
  }
  const path = /^[a-z][a-z0-9+.-]{0,31}:\/\/[^/?#\s]*([^?#\s]*)/i.exec(text)?.[1] ?? '';
  return path.split('/').some((segment) => TOKEN_SEGMENT.test(segment));
}

/**
 * Splits a value into the part that is judged and whether an existing reference exempts it from the name rule.
 * `${NAME}` always exempts (the reference is removed before judging). A bare `$NAME` exempts only when nothing but
 * scaffolding is left around it, so a password such as `pa$word1` is still a secret.
 */
function judge(value: string): { exempt: boolean; literal: string } {
  if (matches(BRACED_REFERENCE, value)) {
    return {
      exempt: true,
      literal: value.replace(BRACED_REFERENCE, '').replace(BARE_REFERENCE, ''),
    };
  }
  if (!matches(BARE_REFERENCE, value)) return { exempt: false, literal: value };
  const rest = value.replace(BARE_REFERENCE, '');
  return SCAFFOLDING.test(rest.trimStart())
    ? { exempt: true, literal: rest }
    : { exempt: false, literal: value };
}

/**
 * True when `value` of the field `field` (a key, a header name, `url`, `command`, an argument label) is a secret.
 * A value that holds an existing `${NAME}` reference is judged without the reference and without its name,
 * so `Bearer ${TOKEN}` is kept as written and is never rewritten.
 */
export function classifySecret(
  field: string,
  value: string,
  patterns: readonly RegExp[] = [],
): boolean {
  if (value === '') return false;
  const { exempt, literal } = judge(value);
  if (!exempt && SECRET_NAME.test(field)) return true;
  return anyWindow(
    literal,
    (text) =>
      patterns.some((re) => matches(re, text)) ||
      matches(CONNECTION_PASSWORD, text) ||
      urlHoldsSecret(text),
  );
}

/**
 * Indexes of the arguments that are secrets: the value after a secret-named flag (`--api-key x`),
 * the value of `--token=x` and `NAME=x` forms, and any argument that is a secret by its value alone.
 */
export function classifyArgs(args: readonly string[], patterns: readonly RegExp[] = []): number[] {
  const found = new Set<number>();
  args.forEach((arg, i) => {
    const eq = arg.indexOf('=');
    if (eq > 0 && classifySecret(arg.slice(0, eq), arg.slice(eq + 1), patterns)) found.add(i);
    else if (classifySecret('', arg, patterns)) found.add(i);
    const next = args[i + 1];
    if (/^--?[A-Za-z][\w-]*$/.test(arg) && next !== undefined && !next.startsWith('-')) {
      if (classifySecret(arg, next, patterns)) found.add(i + 1);
    }
  });
  return [...found].sort((a, b) => a - b);
}

/**
 * Secret shapes inside a whole command line, matched after every reference is removed so `Bearer ${TOKEN}` stays:
 * an Authorization, Cookie or `X-...-Key/Token` header with a literal value, a literal `Bearer` token,
 * `key=value` and `"key": "value"` pairs with a secret-looking name, `-u user:pass` and `-pSECRET` after a mysql command.
 * Not covered: a password in a positional argument (`psql host user pass`), a secret built from several words,
 * a value read from a file or a pipe, and any secret whose key has no secret-looking name.
 */
const COMMAND_SECRETS: readonly RegExp[] = [
  /\b(?:Proxy-)?(?:Authorization|Set-Cookie|Cookie|X-[\w-]{0,64}-(?:Key|Token|Secret|Auth))["']?[ \t]{0,8}:[ \t]{0,8}["']?(?:(?:Bearer|Basic|Token)[ \t]{1,8})?(?!(?:Bearer|Basic|Token)\b)[^\s"'$]/i,
  /\bBearer[ \t]{1,8}(?!(?:Bearer|Basic|Token)\b)[^\s"'$]{8,}/i,
  /(?:key|token|secret|password|passwd)\w{0,40}["']?[ \t]{0,8}[:=][ \t]{0,8}["']?[^\s"',]/i,
  /(?:^|[ \t])(?:-u|--user)(?:[ \t]{1,8}|=)(?!\d+:\d)[^\s:"']{1,128}:[^\s"']/,
  /\bmysql\w{0,12}\b[^|;&\n]{0,200}?(?=[ \t]-p)[ \t]-p[^\s"']/i,
];

const commandHoldsSecret = (text: string, patterns: readonly RegExp[]): boolean => {
  const bare = text.replace(BRACED_REFERENCE, '').replace(BARE_REFERENCE, '');
  return classifySecret('', text, patterns) || COMMAND_SECRETS.some((re) => matches(re, bare));
};

/** True when a command line holds a secret in a word, a `--flag value` pair, a `--flag=value` form or a header, URL or key=value pair. */
export const classifyCommand = (command: string, patterns: readonly RegExp[] = []): boolean =>
  classifyArgs(command.split(/\s+/), patterns).length > 0 ||
  anyWindow(command, (text) => commandHoldsSecret(text, patterns));
