import type { RoutineFacts } from '../types/routine-facts.type';
import { sameArguments } from './same-arguments';

/**
 * The overloads a DROP or ALTER of a routine speaks about. Without an argument list the server accepts only a name
 * that is unique; a list that matches none of them, when there is exactly one, is that one (types are compared by
 * text, and the server would have refused a wrong one). With `IF EXISTS` it would not (`optional`): only an overload
 * the list matches is meant, possibly none. `null`: which of several cannot be determined.
 */
export function matchingOverloads(
  overloads: readonly RoutineFacts[],
  list: string | null,
  optional = false,
): readonly RoutineFacts[] | null {
  if (list === null || (overloads.length < 2 && !optional)) {
    return overloads;
  }
  const matching = overloads.filter((overload) => sameArguments(overload.arguments, list));
  return matching.length === 0 && !optional ? null : matching;
}
