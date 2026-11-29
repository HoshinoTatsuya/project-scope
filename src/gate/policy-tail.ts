/**
 * The tail of `CREATE POLICY name ON table …` for comparison with the reference: lower
 * case, spaces reduced to one and removed around parentheses and commas. The
 * TEXT (with literals and bodies) is compared, not the mask: a reference hidden in a literal or
 * a `$x$…$x$` body does not give a full match.
 */
export function policyTail(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/ ?([(),]) ?/g, '$1')
    .trim();
}
