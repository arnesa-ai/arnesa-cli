/**
 * String order by UTF-16 code unit, never by locale: two machines must
 * compute the same order for the same strings, and `localeCompare` differs between
 * locales.
 */
export function compareCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
