import { relationPositions } from './relation-positions';

/** The names of a query that stand where a relation stands (`relationPositions`), each once. */
export function fromClauseNames(query: string): string[] {
  return [...new Set(relationPositions(query).map(({ name }) => name))];
}
