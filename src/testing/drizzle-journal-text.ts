/** A drizzle-kit 0.x journal: `when` grows, as drizzle-kit writes it (the creation time of the migration). */
export const drizzleJournalText = (...tags: string[]): string =>
  JSON.stringify({
    version: '7',
    dialect: 'postgresql',
    entries: tags.map((tag, idx) => ({ idx, version: '7', when: 1_794_700_000_000 + idx * 1000, tag })),
  });
