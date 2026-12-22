import { SQL_NAME_PATTERN } from '../constants/sql-name-pattern.constant';
import { nameParts } from './name-parts';

/**
 * An SQL expression after `RENAME COLUMN from TO to`: the server binds a policy to the column, not to its name.
 * The case is not compared: the stored expressions are in lower case (`policyTail`).
 */
export function renameInExpression(expression: string, from: string, to: string): string {
  return expression.replace(new RegExp(`'(?:[^']|'')*'|${SQL_NAME_PATTERN.identifier}`, 'g'), (part) =>
    !part.startsWith("'") && nameParts(part)[0]?.toLowerCase() === from.toLowerCase()
      ? `"${to.replaceAll('"', '""')}"`
      : part,
  );
}
