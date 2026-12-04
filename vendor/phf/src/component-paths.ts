export function isComponentMarkdownPath(path: string): boolean {
  const norm = path.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm.endsWith('.md')) return false;
  const segments = norm.split('/');
  return segments.includes('agents') || segments.includes('commands') || segments.includes('rules');
}
