/** The start and everything `next` leads to, directly or through others; from the nearest. */
export function reach(start: string, next: (name: string) => readonly string[]): string[] {
  const seen = new Set([start]);
  // A set gives out what is added to it during the walk.
  for (const name of seen) {
    for (const other of next(name)) {
      seen.add(other);
    }
  }
  return [...seen];
}
