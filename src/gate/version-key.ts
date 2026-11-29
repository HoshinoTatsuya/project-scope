/**
 * The migration version in the notation in which the tool compares it: numbers without
 * leading zeros, without trailing zeros (Flyway: `1`, `1.0`, `01` are one version,
 * and it refuses on the second file; `1_1` = `1.1`).
 */
export function versionKey(version: string): string {
  const parts = version.split(/[._]/).map((part) => BigInt(part));
  while (parts.length > 1 && parts[parts.length - 1] === 0n) {
    parts.pop();
  }
  return parts.join('.');
}
