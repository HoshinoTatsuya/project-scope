/**
 * A key nobody reads is a refusal, as in `scope.json`: `maintenaceRole` would silently drop the maintenance role and
 * its checks. TypeScript catches it in a literal only.
 */
export function refuseUnknownKeys(where: string, options: object, known: readonly string[]): void {
  const unknown = Object.keys(options).filter((key) => !known.includes(key));
  if (unknown.length > 0) {
    throw new Error(
      `${where}: unknown key ${unknown.map((key) => JSON.stringify(key)).join(', ')} (known: ${known.join(', ')})`,
    );
  }
}
