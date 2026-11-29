import { versionKey } from './version-key';

/**
 * Migration versions by numbers: `2` < `10`, `1.9` < `1.10`, `1_1` = `1.1`,
 * `1.0` = `1` (Flyway allows both a dot and an underscore; trailing zeros
 * mean nothing). Those equal as numbers are ordered by text, so that the order does not depend on the
 * order of reading the directory (the gate rejects equal versions earlier).
 */
export function compareVersions(left: string, right: string): number {
  const a = versionKey(left).split('.').map(BigInt);
  const b = versionKey(right).split('.').map(BigInt);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const x = a[index] ?? -1n;
    const y = b[index] ?? -1n;
    if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return left < right ? -1 : left > right ? 1 : 0;
}
