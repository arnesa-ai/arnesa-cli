import type { Notice, TableEntry } from '../types';
import type { ProjectFiles } from './types';
import { canonicalPathsForSkill } from './canonical-paths';
import { extractSourcePrefixAndSuffix, fileText, hasArnesaMarker, isValidName } from './shared';

const CREDENTIAL_FILE_REGEX =
  /\.(env|pem|key|p12|pfx)$|id_rsa|id_ed25519|\.npmrc|\.netrc|\.pypirc|\.git-credentials|auth\.json|credentials|service-account/i;

function isCredentialFile(name: string): boolean {
  return CREDENTIAL_FILE_REGEX.test(name);
}

export function readSkillDir(
  entry: TableEntry,
  files: ProjectFiles,
): { files: Map<string, { bytes: Uint8Array; executable?: boolean }>; notices: Notice[] } {
  const result = new Map<string, { bytes: Uint8Array; executable?: boolean }>();
  const notices: Notice[] = [];

  const basePath = extractSourcePrefixAndSuffix(entry.path ?? '').prefix;
  const skillDirs = new Map<string, string>();

  for (const [path] of files) {
    if (!path.startsWith(basePath)) continue;

    const relativePath = path.slice(basePath.length);
    const parts = relativePath.split('/');
    if (parts.length === 0) continue;

    const skillName = parts[0];
    if (!skillName) continue;
    if (!isValidName(skillName)) {
      notices.push({
        kind: entry.kind,
        component: skillName,
        code: 'INVALID_NAME',
        message: 'The name cannot be used in a path.',
      });
      continue;
    }

    if (parts.length > 6) {
      notices.push({
        kind: entry.kind,
        component: skillName,
        code: 'NOT_CONVERTIBLE',
        message: `Skill directory exceeds maximum depth of 6: ${path}`,
      });
      continue;
    }

    const skillRoot = `${basePath}${skillName}/`;
    if (!skillDirs.has(skillName)) {
      skillDirs.set(skillName, skillRoot);
    }
  }

  for (const [skillName, skillRoot] of skillDirs) {
    let fileCount = 0;
    let totalBytes = 0;

    const skillMd = fileText(files, `${skillRoot}SKILL.md`);
    if (skillMd && hasArnesaMarker(skillMd)) {
      notices.push({
        kind: entry.kind,
        component: skillName,
        code: 'NOT_CONVERTIBLE',
        message: 'Skill SKILL.md contains an Arnesa marker and cannot be converted.',
      });
      continue;
    }

    for (const [path, file] of files) {
      if (!path.startsWith(skillRoot)) continue;
      if (path === skillRoot) continue;

      const relativePath = path.slice(skillRoot.length);
      const fileName = path.split('/').pop() ?? '';
      if (isCredentialFile(fileName)) {
        notices.push({
          kind: entry.kind,
          component: skillName,
          code: 'NOT_CONVERTIBLE',
          message: `Credential file skipped: ${fileName}`,
        });
        continue;
      }

      if (!file.bytes) continue;

      fileCount++;
      totalBytes += file.bytes.byteLength;

      if (fileCount > 200) {
        notices.push({
          kind: entry.kind,
          component: skillName,
          code: 'NOT_CONVERTIBLE',
          message: `Skill directory exceeds 200 files: ${skillName}`,
        });
        break;
      }
      if (file.bytes.byteLength > 256 * 1024) {
        notices.push({
          kind: entry.kind,
          component: skillName,
          code: 'NOT_CONVERTIBLE',
          message: `File exceeds 256 KiB: ${path}`,
        });
        continue;
      }
      if (totalBytes > 1024 * 1024) {
        notices.push({
          kind: entry.kind,
          component: skillName,
          code: 'NOT_CONVERTIBLE',
          message: `Skill directory exceeds 1 MiB total: ${skillName}`,
        });
        break;
      }

      const text = file.bytes.byteLength > 0 ? fileText(files, path) : null;
      if (text && hasArnesaMarker(text)) {
        notices.push({
          kind: entry.kind,
          component: skillName,
          code: 'NOT_CONVERTIBLE',
          message: `File contains an Arnesa marker and cannot be converted: ${relativePath}`,
        });
        continue;
      }

      const canonicalPath = canonicalPathsForSkill(entry.kind, skillName, relativePath);
      if (result.has(canonicalPath)) {
        notices.push({
          kind: entry.kind,
          component: skillName,
          code: 'NOT_CONVERTIBLE',
          message: `Two components write different content to ${canonicalPath}; the first is kept.`,
        });
        continue;
      }

      result.set(canonicalPath, { bytes: file.bytes, executable: file.executable });
    }
  }

  return { files: result, notices };
}
