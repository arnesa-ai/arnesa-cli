import { parseYamlFrontmatter } from './parser-utils';
import { PERMISSIVE_SPDX_SET, classifyLicenseText } from './license-detector';
import type { ExcludedPath, Tree } from './types';

export const POLICY_EXCLUDED_SKILLS = ['skills/docx', 'skills/pdf', 'skills/pptx', 'skills/xlsx'];

export const REFUSED_REPOSITORIES = ['code-yeongyu/oh-my-opencode', 'mindfold-ai/trellis'];

function isLicenseFileName(fileName: string): boolean {
  const upper = fileName.toUpperCase();
  return (
    upper.startsWith('LICENSE') ||
    upper.startsWith('LICENCE') ||
    upper.startsWith('COPYING') ||
    upper.startsWith('UNLICENSE')
  );
}

/**
 * A `license` value that points at a specific licence file in the same directory:
 * "Complete terms in LICENSE.txt" (anthropics/skills) or "SEE LICENSE IN LICENSE".
 * Anchored to the whole trimmed value with no extra words. Returns the referenced filename.
 */
function extractLicensePointerTarget(value: string): string | null {
  const trimmed = value.trim();
  const match =
    /^(?:(?:complete|full)\s+terms\s+in|see\s+licen[sc]e\s+in|licen[sc]e:\s*see)\s+([a-zA-Z0-9_.-]+)$/i.exec(
      trimmed,
    );
  if (match) return match[1]!;
  if (/^(?:the\s+)?licen[sc]e(?:\.txt|\.md)?$/i.test(trimmed)) {
    return trimmed.replace(/^the\s+/i, '');
  }
  return null;
}

export function isRefusedRepository(repoUrl: string): boolean {
  const norm = repoUrl
    .toLowerCase()
    .replace(/\.git\/?$/, '')
    .replace(/\/+$/, '');
  for (const ref of REFUSED_REPOSITORIES) {
    if (norm.endsWith(ref)) {
      return true;
    }
  }
  return false;
}

export function detectExclusions(
  tree: Tree,
  options: {
    repoUrl?: string;
    subpath?: string;
    adminExcludes?: string[];
  } = {},
): { excludedPaths: Set<string>; exclusions: ExcludedPath[] } {
  const excludedPaths = new Set<string>();
  const exclusions: ExcludedPath[] = [];
  const enc = new TextDecoder('utf-8', { fatal: false });

  function addExclusion(relPath: string, reason: string) {
    const clean = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!excludedPaths.has(clean)) {
      excludedPaths.add(clean);
      exclusions.push({ path: clean, reason });
    }
  }

  // 1. Admin excludes
  if (options.adminExcludes) {
    for (const p of options.adminExcludes) {
      addExclusion(p, 'excluded_by_admin');
    }
  }

  // 2. Policy excludes for anthropics/skills, matched against full repository paths: an import
  // below a policy path is refused, and an import above it excludes it (relative to the subpath).
  const isAnthropicSkills = /(^|\/)anthropics\/skills$/i.test(
    (options.repoUrl ?? '').replace(/\.git\/?$/i, '').replace(/\/+$/, ''),
  );
  if (isAnthropicSkills) {
    const sub = (options.subpath ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    for (const p of POLICY_EXCLUDED_SKILLS) {
      if (sub === p || sub.startsWith(`${p}/`)) {
        const err = new Error('This path of the repository is excluded by policy');
        (err as { code?: string }).code = 'VALIDATION_ERROR';
        throw err;
      }
      if (sub === '') addExclusion(p, 'excluded_by_policy');
      else if (p.startsWith(`${sub}/`)) addExclusion(p.slice(sub.length + 1), 'excluded_by_policy');
    }
  }

  // 3. Scan tree for nested license files and frontmatter licenses
  for (const [filePath, entry] of tree.entries()) {
    const norm = filePath.replace(/\\/g, '/');

    // Nested license file: e.g. foo/bar/LICENSE or foo/bar/LICENSE.txt
    if (norm.includes('/')) {
      const parts = norm.split('/');
      if (isLicenseFileName(parts[parts.length - 1]!)) {
        if (entry.bytes) {
          const classified = classifyLicenseText(enc.decode(entry.bytes));
          if (classified.licenseClass !== 'permissive') {
            const dir = parts.slice(0, -1).join('/');
            addExclusion(dir, `nested_license: ${classified.licenseClass}`);
          }
        }
      }
    }

    // SKILL.md frontmatter license
    if (norm.endsWith('/SKILL.md') || norm === 'SKILL.md') {
      if (entry.bytes) {
        const { data } = parseYamlFrontmatter(enc.decode(entry.bytes), norm);
        if (data?.license && typeof data.license === 'string') {
          const lic = data.license.trim();
          const dir = norm.includes('/') ? norm.slice(0, norm.lastIndexOf('/')) : '';
          if (!PERMISSIVE_SPDX_SET.has(lic)) {
            const targetFile = extractLicensePointerTarget(lic);
            let hasPermissivePointer = false;
            if (targetFile) {
              const targetPath = dir ? `${dir}/${targetFile}` : targetFile;
              const targetEntry = tree.get(targetPath);
              if (targetEntry?.bytes) {
                const targetClass = classifyLicenseText(enc.decode(targetEntry.bytes));
                if (targetClass.licenseClass === 'permissive') {
                  hasPermissivePointer = true;
                }
              }
            }
            if (!hasPermissivePointer) {
              addExclusion(dir || norm, 'nested_license: unrecognised');
            }
          }
        }
      }
    }

    // Nested plugin.json license
    if (norm.includes('/') && norm.endsWith('/plugin.json')) {
      if (entry.bytes) {
        try {
          const text = enc.decode(entry.bytes);
          const parsed = JSON.parse(text);
          if (parsed.license && typeof parsed.license === 'string') {
            const lic = parsed.license.trim();
            const dir = norm.slice(0, norm.lastIndexOf('/'));
            if (!PERMISSIVE_SPDX_SET.has(lic)) {
              const targetFile = extractLicensePointerTarget(lic);
              let hasPermissivePointer = false;
              if (targetFile) {
                const targetPath = dir ? `${dir}/${targetFile}` : targetFile;
                const targetEntry = tree.get(targetPath);
                if (targetEntry?.bytes) {
                  const targetClass = classifyLicenseText(enc.decode(targetEntry.bytes));
                  if (targetClass.licenseClass === 'permissive') {
                    hasPermissivePointer = true;
                  }
                }
              }
              if (!hasPermissivePointer) {
                addExclusion(dir, 'nested_license: unrecognised');
              }
            }
          }
        } catch {
          // ignore
        }
      }
    }
  }

  return { excludedPaths, exclusions };
}
