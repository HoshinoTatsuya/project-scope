/** The names of a routine body with every reading a `search_path` of the routine adds: `items` may be `app.items`. */
export function withPathSchemas(names: readonly string[], schemas: readonly string[]): string[] {
  const bare = names.filter((name) => !name.includes('.'));
  return [...new Set([...names, ...schemas.flatMap((schema) => bare.map((name) => `${schema}.${name}`))])];
}
