import { sha256Hex } from './hash';
import { LICENSE_TEXTS } from './license-texts';
import { compareCodeUnit } from './safe';
import type { LicenseClass, LicenseDetectionResult, Tree, TreeEntry } from './types';

export const PERMISSIVE_SPDX_SET = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'Unlicense',
  'CC0-1.0',
]);

export const RESTRICTED_SPDX_SET = new Set(['AGPL-3.0-only', 'GPL-3.0-only']);

const HOSTILE_MARKERS = [
  'commons clause',
  'non commercial',
  'noncommercial',
  'sustainable use',
  'no military use',
  'nuclear',
];

const NOTICE_START = /^(?:copyright\b[:\s]*|©\s*|\(c\)\s*)/i;
// Licence files are often Markdown: the notice arrives as "# Copyright …", "* Copyright …",
// "> Copyright …" or a numbered item. The marker is not part of the notice.
const NOTICE_PREFIX = /^(?:[#>]+\s*|[-*+]\s+|\d+[.)]\s+)+/;
const NOTICE_RESTRICTION_WORDS =
  /\b(forbid\w*|prohibit\w*|not|no|may|shall|must|only|except|unless|without|permit\w*|allow\w*|use[sd]?|licen[sc]\w*|ban\w*|resale\w*|redistribut\w*|modifi\w*|restrict\w*|condition\w*|warrant\w*|liab\w*|claim\w*|damage\w*|authoriz\w*|authoris\w*|proprieta\w*|commercial\w*|noncommercial\w*|copi\w*|copying)\b/i;
// The word, an optional (c)/©, then an optional year — "2026", "2014-2026", "2014-present" — or the
// "[yyyy]" placeholder the Apache-2.0 appendix uses. What follows is the holder.
const NOTICE_HEAD =
  /^(?:copyright\b[:\s]*|©\s*|\(c\)\s*)+(?:(?:\d{4}(?:\s*[-–]\s*(?:\d{4}|present))?|\[yyyy\])\s*[,;]?\s*)?(?:by\s+)?/i;

/**
 * A copyright notice names a holder: "Copyright GitHub, Inc.", "Copyright (c) 2025 Acme Inc.",
 * "Copyright 2009 The Go Authors. All rights reserved.". The holder starts with a capital, or with
 * the "[yyyy]" placeholder. Prose that merely begins with the word keeps going in lower case
 * ("copyright notice that is included in or attached to the work" is Apache-2.0 body text), stays
 * in the comparison, and so an added restriction breaks the full-text match.
 */
function isCopyrightNotice(line: string): boolean {
  const body = line.replace(NOTICE_PREFIX, '').trim();
  if (!NOTICE_START.test(body) || body.length > 120) return false;
  const head = NOTICE_HEAD.exec(body);
  if (!head) return false;
  const holder = body.slice(head[0].length).trim();
  if (!holder) return false;

  // Capital includes letters outside ASCII ("Copyright © Éditions"); "[" is the [yyyy] placeholder.
  if (!/^[\p{Lu}[]/u.test(holder)) return false;

  // Strip trailing "All rights reserved[.]]"
  const withoutAllRights = holder.replace(/\s*all\s+rights\s+reserved\.?$/i, '').trim();
  if (!withoutAllRights) return true;

  // A period at the very end of the holder is punctuation ending the copyright statement
  const holderWithoutTrailingDot = withoutAllRights.replace(/[.,;]+$/, '').trim();
  if (!holderWithoutTrailingDot) return true;

  // Sentence break check:
  // Reject any sentence breaks (. ! ?) inside the holder other than initials, emails, URLs, or company suffixes
  const stripped = holderWithoutTrailingDot
    .replace(/<[^>]*>|\([^)]*\)/g, ' ')
    .replace(/\b[A-Za-z]\./g, ' ')
    .replace(/\b(inc|ltd|llc|corp|co|gmbh|s\.a|b\.v|pbc)\.(?=\s*(?:,|$|\band\b|&|\())/gi, ' ');
  if (/[.!?]/.test(stripped)) return false;

  // Company suffix followed by regular words without connector is a sentence break (e.g. "Acme Inc. Resale Banned")
  if (/\b(inc|ltd|llc|corp|co|gmbh|s\.a|b\.v|pbc)\.\s+[A-Za-z]/i.test(holderWithoutTrailingDot))
    return false;

  // Check word count: at most 8 words
  const words = holderWithoutTrailingDot.split(/\s+/).filter(Boolean);
  if (words.length > 8) return false;

  // Hostile markers and restriction words
  const lower = holderWithoutTrailingDot.toLowerCase();
  if (HOSTILE_MARKERS.some((m) => lower.includes(m))) return false;
  if (NOTICE_RESTRICTION_WORDS.test(lower)) return false;

  return true;
}

// Titles that licence files commonly put above the canonical text (normalised form)
const LICENSE_TITLES: Record<string, string[]> = {
  MIT: [
    'mit license',
    'the mit license',
    'the mit license mit',
    'mit license mit',
    'mit licence',
    'mit',
  ],
  'BSD-2-Clause': [
    'bsd 2 clause license',
    'the 2 clause bsd license',
    'bsd 2 clause simplified license',
    'bsd 2 clause',
  ],
  'BSD-3-Clause': [
    'bsd 3 clause license',
    'the 3 clause bsd license',
    'bsd 3 clause new or revised license',
    'bsd 3 clause',
  ],
  ISC: ['isc license', 'the isc license', 'isc'],
  '0BSD': ['bsd zero clause license', 'zero clause bsd license', '0bsd'],
  Unlicense: ['the unlicense', 'unlicense'],
  'CC0-1.0': [],
  'Apache-2.0': [],
};

/**
 * Normalizes license text per Arnesa specification:
 * NFKC, lowercase, remove copyright lines, remove punctuation/symbols, collapse whitespace.
 */
export function normalizeLicenseText(raw: string): string {
  if (!raw) return '';

  // 1. NFKC normalization. Lowercasing waits until after the notice filter: a notice line is
  // recognised by the capital that starts its holder, which lowercasing erases.
  let text = raw.normalize('NFKC');

  // Handle unicode non-breaking hyphens (U+2011) or dashes before punctuation removal
  text = text.replace(/[‐‑‒–—―]/g, ' ');

  // 2. Remove copyright notice lines (a holder line, not a sentence) and the
  // "All rights reserved." line that directly follows one
  const lines = text.split(/\r?\n/);
  let previousWasNotice = false;
  const filteredLines = lines.filter((line) => {
    const trimmed = line.trim();
    if (isCopyrightNotice(trimmed)) {
      previousWasNotice = true;
      return false;
    }
    if (previousWasNotice && /^all rights reserved\.?$/i.test(trimmed)) {
      return false;
    }
    if (trimmed !== '') previousWasNotice = false;
    return true;
  });
  text = filteredLines.join('\n').toLowerCase();

  // 3. Remove punctuation, symbols, formatting, zero-width chars (keep letters and digits)
  text = text.replace(/[^\p{L}\p{N}\s]/gu, ' ');

  // 4. Collapse whitespace
  text = text.trim().replace(/\s+/g, ' ');

  return text;
}

// Cache of normalized canonical license texts
const canonicalNormalizedTexts = new Map<string, string>();

function getCanonicalNormalizedText(spdxId: string): string {
  if (canonicalNormalizedTexts.has(spdxId)) {
    return canonicalNormalizedTexts.get(spdxId)!;
  }
  const raw = LICENSE_TEXTS[spdxId];
  if (raw === undefined) return '';
  const norm = normalizeLicenseText(raw);
  canonicalNormalizedTexts.set(spdxId, norm);
  return norm;
}

/**
 * Markers that end the licence terms themselves; what follows is an instructional appendix that a
 * repository may leave out ("attach the following boilerplate notice…"). Apache-2.0 is published in
 * both shapes — kubernetes and home-assistant ship the appendix, openssl and frontend-design stop at
 * "END OF TERMS AND CONDITIONS" — so both are accepted *as complete texts*. The trim is on the
 * reference, never on the input: a repository that appends anything of its own is longer than the
 * trimmed form, matches nothing, and reaches the marker scan.
 */
const CANONICAL_TERMINATORS = ['end of terms and conditions'];

function getCanonicalForms(spdxId: string): string[] {
  const canon = getCanonicalNormalizedText(spdxId);
  if (!canon) return [];
  const forms = [canon];
  for (const marker of CANONICAL_TERMINATORS) {
    const at = canon.indexOf(marker);
    if (at !== -1) forms.push(canon.slice(0, at + marker.length));
  }
  return forms;
}

export function classifyLicenseText(text: string): {
  spdx: string | null;
  licenseClass: LicenseClass;
} {
  const norm = normalizeLicenseText(text);
  if (!norm) {
    return { spdx: null, licenseClass: 'missing' };
  }

  // Exact comparison against permissive set first: the hostile-marker scan is the SECOND check
  // (spec "markers ... force NOASSERTION as a second check"). A text that is already byte-equal to a
  // canonical permissive licence carries no added restriction, and the genuine Unlicense text says
  // "commercial or non-commercial", which the marker scan would otherwise reject on its own.
  // Every text that is not an exact match — an appended restriction, a second licence, a marker —
  // still reaches the scan below and fails closed.
  for (const spdx of PERMISSIVE_SPDX_SET) {
    const forms = getCanonicalForms(spdx);
    if (forms.length === 0) continue;
    if (
      forms.includes(norm) ||
      (LICENSE_TITLES[spdx] ?? []).some((t) => forms.some((f) => norm === `${t} ${f}`))
    ) {
      return { spdx, licenseClass: 'permissive' };
    }
  }

  // Hostile markers
  for (const marker of HOSTILE_MARKERS) {
    if (norm.includes(marker)) {
      return { spdx: 'NOASSERTION', licenseClass: 'unrecognised' };
    }
  }

  // Exact comparison against known restricted set
  for (const spdx of RESTRICTED_SPDX_SET) {
    const canon = getCanonicalNormalizedText(spdx);
    if (canon && norm.startsWith(canon)) {
      return { spdx, licenseClass: 'restricted' };
    }
  }

  return { spdx: 'NOASSERTION', licenseClass: 'unrecognised' };
}

export function isRootLicenseFile(path: string): boolean {
  const norm = path.replace(/\\/g, '/');
  // At root: LICENSE*, LICENCE*, COPYING*, UNLICENSE*
  if (!norm.includes('/')) {
    const upper = norm.toUpperCase();
    return (
      upper.startsWith('LICENSE') ||
      upper.startsWith('LICENCE') ||
      upper.startsWith('COPYING') ||
      upper.startsWith('UNLICENSE')
    );
  }
  // Or directly in LICENSES/
  if (norm.startsWith('LICENSES/') && norm.split('/').length === 2) {
    return true;
  }
  return false;
}

export function detectRootLicense(tree: Tree): LicenseDetectionResult {
  const licenseFiles: { path: string; entry: TreeEntry }[] = [];

  for (const [path, entry] of tree.entries()) {
    if (isRootLicenseFile(path)) {
      licenseFiles.push({ path, entry });
    }
  }

  // Sort files for deterministic inspection
  licenseFiles.sort((a, b) => compareCodeUnit(a.path, b.path));

  if (licenseFiles.length > 0) {
    const fileResults: {
      path: string;
      spdx: string | null;
      licenseClass: LicenseClass;
      hash: string;
    }[] = [];

    for (const lf of licenseFiles) {
      let fileBytes = lf.entry.bytes;
      if (!fileBytes) {
        continue;
      }
      // Cap read to 64 KB
      if (fileBytes.length > 64 * 1024) {
        fileBytes = fileBytes.slice(0, 64 * 1024);
      }
      const rawText = new TextDecoder('utf-8', { fatal: false }).decode(fileBytes);
      const hash = lf.entry.hash ?? sha256Hex(fileBytes);
      const res = classifyLicenseText(rawText);
      fileResults.push({
        path: lf.path,
        spdx: res.spdx,
        licenseClass: res.licenseClass,
        hash,
      });
    }

    // The licence files read, in examination order (the order the weakest-class rule walked them),
    // as catalog evidence. A file whose SPDX could not be detected is recorded as NOASSERTION.
    const licenseFileList = fileResults.map((r) => ({
      path: r.path,
      sha256: r.hash,
      spdx: r.spdx ?? 'NOASSERTION',
    }));

    if (fileResults.length === 0) {
      return {
        license_spdx: null,
        license_class: 'missing',
        license_source: null,
        license_file_hash: null,
        license_files: [],
        flag: "licence missing, ask the author's permission",
      };
    }

    // Weakest class wins: any file that is not recognised as permissive (an empty or
    // copyright-only file included) or is restricted makes the whole repository fail closed
    const hasUnrecognised = fileResults.some(
      (r) => r.licenseClass !== 'permissive' && r.licenseClass !== 'restricted',
    );
    const hasRestricted = fileResults.some((r) => r.licenseClass === 'restricted');

    if (hasUnrecognised) {
      return {
        license_spdx: 'NOASSERTION',
        license_class: 'unrecognised',
        license_source: 'file',
        license_file_hash: fileResults[0]?.hash ?? null,
        license_files: licenseFileList,
        flag: 'licence not recognised or not permissive',
      };
    }

    if (hasRestricted) {
      const rest = fileResults.find((r) => r.licenseClass === 'restricted')!;
      return {
        license_spdx: rest.spdx,
        license_class: 'restricted',
        license_source: 'file',
        license_file_hash: rest.hash,
        license_files: licenseFileList,
        flag: 'licence not recognised or not permissive',
      };
    }

    // All files are permissive
    const first = fileResults[0]!;
    return {
      license_spdx: first.spdx,
      license_class: 'permissive',
      license_source: 'file',
      license_file_hash: first.hash,
      license_files: licenseFileList,
      flag: null,
    };
  }

  // Fallback: check plugin.json or package.json declared license field
  let declaredField: string | null = null;
  const packageJsonEntry = tree.get('package.json');
  const pluginJsonEntry = tree.get('.claude-plugin/plugin.json') ?? tree.get('plugin.json');

  const checkJsonEntry = (entry?: TreeEntry): string | null => {
    if (!entry || !entry.bytes) return null;
    try {
      const text = new TextDecoder('utf-8', { fatal: false }).decode(entry.bytes);
      const parsed = JSON.parse(text) as { license?: unknown };
      if (typeof parsed?.license === 'string') {
        return parsed.license.trim();
      }
    } catch {
      // ignore
    }
    return null;
  };

  declaredField = checkJsonEntry(pluginJsonEntry) ?? checkJsonEntry(packageJsonEntry);

  if (declaredField) {
    if (PERMISSIVE_SPDX_SET.has(declaredField)) {
      return {
        license_spdx: declaredField,
        license_class: 'declared',
        license_source: 'declared',
        license_file_hash: null,
        license_files: [],
        flag: 'licence declared, no licence text',
      };
    }
    // Complex expression like "MIT OR GPL-3.0" or "UNLICENSED"
    return {
      license_spdx: 'NOASSERTION',
      license_class: 'unrecognised',
      license_source: 'declared',
      license_file_hash: null,
      license_files: [],
      flag: 'licence not recognised or not permissive',
    };
  }

  // No license found
  return {
    license_spdx: null,
    license_class: 'missing',
    license_source: null,
    license_file_hash: null,
    license_files: [],
    flag: "licence missing, ask the author's permission",
  };
}
