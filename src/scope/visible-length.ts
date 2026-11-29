/**
 * The length of a text as a human sees it: in code points (an emoji is one character, not
 * two UTF-16 units), without invisible characters (`\p{Cf}`: the zero-width space, BOM;
 * `Default_Ignorable_Code_Point`: fillers like U+3164) and control
 * characters, whitespace of any kind in a row counts as one, none at the edges. A reason
 * of ten zero-width spaces would otherwise pass the length threshold without explaining
 * anything.
 */
export function visibleLength(text: string): number {
  const visible = text
    .replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, ' ')
    .replace(/[\p{Z}\s]+/gu, ' ')
    .trim();
  return [...visible].length;
}
