export const MAX_RAW_BYTES = 20 * 1024 * 1024; // 20 MB
export const MAX_DECOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MB
export const MAX_ENTRIES = 3000;
export const MAX_PAX_HEADER_BYTES = 4 * 1024; // 4 KB
export const MAX_FILE_SIZE = 2 * 1024 * 1024; // 2 MB
export const MAX_LICENSE_FILE_SIZE = 64 * 1024; // 64 KB
export const MAX_KEPT_FILES = 500;
// The production import (importHarness) and the seed dry run read beyond the 500th file so
// detectExclusions can see a nested licence or SKILL.md beyond the 500th file. Everything else
// (scans, compile-db, Doctor, bulk scripts) stays at the 500 default.
export const IMPORT_MAX_KEPT_FILES = 3000;
export const MAX_TOTAL_KEPT_BYTES = 20 * 1024 * 1024; // 20 MB
/** A link chain is followed at most this many times before it is refused. */
export const MAX_LINK_CHAIN = 8;
export const MAX_LINK_FILE_PAIRS = 50_000; // links x kept-tree files: bounds the reach computation
export const TIMEOUT_BUDGET_MS = 25_000; // 25 seconds
export const IDLE_TIMEOUT_MS = 5_000; // 5 seconds

/* eslint-disable no-control-regex */
export const FORBIDDEN_PATH_CHARS = new RegExp(
  '[\\r\\n\\x00-\\x1F\\x7F-\\x9F\\\\\\u202A-\\u202E\\u2066-\\u2069\\u200B-\\u200D\\uFEFF\\u200E\\u200F\\u00AD\\u2060]',
);
/* eslint-enable no-control-regex */
