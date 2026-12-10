import { COMPONENT_KINDS, compareCodeUnit } from '@arnesa/compile';
import type { ComponentKind, Notice } from '@arnesa/compile';
import type { Component } from '@arnesa/phf';
import { oneLine } from '../install/card';
import type { Plan } from '../install/plan';
import { redact } from '../mcp/redact';
import { messages } from '../messages';

/** One thing that was not carried over: a whole component, or a part of it (a secret entry, a field). */
export interface LeftOut {
  name: string | null;
  code: Notice['code'] | 'ARNESA_INSTALLED' | 'CONFLICT' | 'skipped';
  message: string;
}

export interface KindReport {
  kind: ComponentKind;
  found: number;
  /** Components with at least one file created or changed. */
  written: number;
  /** Components whose files were all in place already. */
  unchanged: number;
  left: LeftOut[];
}

export interface MigrationReport {
  from: string;
  to: string;
  slug: string;
  kinds: KindReport[];
  /** What Arnesa installed itself and the command that brings it to the target. */
  installed: { slug: string; message: string }[];
  /** Files in the source locations that were not opened, with the reason. */
  skippedFiles: { path: string; reason: string }[];
  footer: string[];
}

export interface ReportInput {
  from: string;
  to: string;
  slug: string;
  /** Read from the user's own files. */
  components: readonly Component[];
  /** Components that the ownership step took out: found, but Arnesa's. */
  installedComponents: readonly { kind: ComponentKind; name: string }[];
  /** File reader, project reader and compile notices together. */
  notices: readonly Notice[];
  installed: readonly { slug: string; message: string }[];
  skippedFiles: readonly { path: string; reason: string }[];
}

/** Everything in the report came from project files: it is one line and passes the redaction function. */
export const safeText = (text: string): string => redact(oneLine(text));

/**
 * Per component kind: what was found, what a plan writes, and what is left with a code. Built from
 * the preview plan, so it is the same before and after the question; it names fields and keys, never values.
 */
export function buildReport(input: ReportInput, plan: Plan): MigrationReport {
  const kinds = COMPONENT_KINDS.map((kind): KindReport => {
    const found = new Set<string>();
    for (const c of input.components) if (c.kind === kind) found.add(c.name);
    for (const c of input.installedComponents) if (c.kind === kind) found.add(c.name);

    const left = new Map<string, LeftOut>();
    const leave = (entry: LeftOut) => {
      const out = {
        name: entry.name === null ? null : safeText(entry.name),
        code: entry.code,
        message: safeText(entry.message),
      };
      left.set(`${out.name}\0${out.code}\0${out.message}`, out);
    };
    for (const n of input.notices) {
      if (n.kind !== kind) continue;
      if (n.component !== null) found.add(n.component);
      leave({ name: n.component, code: n.code, message: n.message });
    }
    for (const c of input.installedComponents) {
      if (c.kind === kind)
        leave({ name: c.name, code: 'ARNESA_INSTALLED', message: messages.installedLeft });
    }

    // One status per component: a conflict wins, then a change, then "already there".
    const outcome = new Map<string, 'conflict' | 'written' | 'unchanged' | 'skipped'>();
    // A rule block holds every rule that was carried over (the item names only the first): its outcome is each one's.
    const inBlock = input.components
      .filter(
        (c) =>
          c.kind === kind && !input.notices.some((n) => n.kind === kind && n.component === c.name),
      )
      .map((c) => c.name);
    for (const p of plan.items) {
      if (p.item.kind !== kind || p.item.component === null) continue;
      const names =
        p.item.kind === 'rule' && p.item.mode === 'block' ? inBlock : [p.item.component];
      for (const name of names) {
        if (p.action === 'conflict') {
          outcome.set(name, 'conflict');
          leave({ name, code: 'CONFLICT', message: p.note ?? 'the destination already exists' });
        } else if (p.action === 'skipped') {
          outcome.set(name, 'skipped');
          leave({ name, code: 'skipped', message: p.note ?? 'needs your confirmation' });
        } else if (p.action === 'create' || p.action === 'modify') {
          if (outcome.get(name) !== 'conflict') outcome.set(name, 'written');
        } else if (p.action === 'identical' && !outcome.has(name)) {
          outcome.set(name, 'unchanged');
        }
      }
    }
    const count = (status: 'written' | 'unchanged') =>
      [...outcome.values()].filter((o) => o === status).length;
    return {
      kind,
      found: found.size,
      written: count('written'),
      unchanged: count('unchanged'),
      left: [...left.values()].sort((a, b) =>
        compareCodeUnit(
          `${a.name ?? ''}\0${a.code}\0${a.message}`,
          `${b.name ?? ''}\0${b.code}\0${b.message}`,
        ),
      ),
    };
  });
  return {
    from: input.from,
    to: input.to,
    slug: input.slug,
    kinds,
    installed: input.installed.map((i) => ({
      slug: safeText(i.slug),
      message: safeText(i.message),
    })),
    skippedFiles: input.skippedFiles
      .map((f) => ({ path: safeText(f.path), reason: safeText(f.reason) }))
      .sort((a, b) => compareCodeUnit(a.path, b.path)),
    footer: [
      messages.migrateUnscanned,
      messages.migrateNotMigrated,
      messages.migrateSourceKept(input.slug),
    ],
  };
}

/** The report as text: a table with horizontal rules only, then the left-out lines and the footer. */
export function reportLines(report: MigrationReport): string[] {
  const [kindHead, ...numberHeads] = messages.migrateKindsHeader;
  const row = (kind: string, numbers: readonly (string | number)[]) =>
    `  ${kind.padEnd(9)} ${numbers.map((n) => String(n).padStart(9)).join(' ')}`;
  const rule = `  ${'─'.repeat(9 + 10 * numberHeads.length)}`;
  const lines = ['', row(kindHead, numberHeads), rule];
  for (const k of report.kinds) {
    lines.push(row(k.kind, [k.found, k.written, k.unchanged, k.left.length]));
  }
  lines.push(rule);
  const left = report.kinds.flatMap((k) => k.left.map((l) => ({ kind: k.kind, ...l })));
  if (left.length > 0) {
    lines.push('', messages.migrateLeftIntro);
    for (const l of left) {
      lines.push(`  ${l.kind} ${l.name ?? '-'}  ${l.code}: ${l.message}`);
    }
  }
  if (report.installed.length > 0) {
    lines.push(
      '',
      messages.migrateInstalledIntro,
      ...report.installed.map((i) => `  ${i.message}`),
    );
  }
  if (report.skippedFiles.length > 0) {
    lines.push('', messages.migrateSkippedIntro);
    for (const f of report.skippedFiles) lines.push(`  ${f.path}: ${f.reason}`);
  }
  return [...lines, '', ...report.footer.map((f) => `  ${f}`)];
}
