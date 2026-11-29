import { SCOPE_COLUMN_TYPE } from '../constants/scope-column-type.constant';
import { SCOPE_ID_FORMAT } from '../constants/scope-id-format.constant';
import type { ProjectScope } from '../types/project-scope.type';

/**
 * The scope value as text for `set_config`, checked by the column type BEFORE the
 * query. An empty value is a refusal: an empty string in the policy means "not
 * set" (zero rows), and a caller who passed an empty id by mistake would get
 * a silent "nothing there" instead of a refusal. A value that the server will not
 * cast to the column type is a refusal here too, not a cast error on the
 * first query of the work. A value that looks like another one is a refusal:
 * control and invisible characters (NUL, the zero-width space, BOM,
 * fillers like U+3164), a lone UTF-16 surrogate (`'a\ud800b'` and
 * `'a\udc00b'` would go to the database as one `a�b`), a space at the edges, a form other than NFKC (decomposed
 * `é`, fullwidth `ａｃｍｅ`) — `acme` and `acme\u200b` look like one
 * scope, but are two for the server. An integer is brought to one notation (`-0` → `0`), a uuid to
 * lower case: one scope — one text (nesting is checked by it).
 *
 * The value itself does not get into the refusal text: the text goes to logs, and the value is
 * someone else's input.
 */
export function scopeIdText(scope: ProjectScope, scopeId: unknown): string {
  const fail = (why: string): never => {
    throw new Error(`scope value ${scope.setting} (${scope.columnType}): ${why}`);
  };
  let text: string;
  if (typeof scopeId === 'string') {
    text = scopeId;
  } else if (typeof scopeId === 'bigint' || (typeof scopeId === 'number' && Number.isSafeInteger(scopeId))) {
    if (scope.columnType !== SCOPE_COLUMN_TYPE.bigint && scope.columnType !== SCOPE_COLUMN_TYPE.integer) {
      return fail(`a number for a ${scope.columnType} column`);
    }
    text = String(scopeId);
  } else {
    return fail(
      `a string was expected${typeof scopeId === 'number' ? ' (the number is not an integer or outside the safe range)' : `, got ${typeof scopeId}`}`,
    );
  }
  if (text.trim() === '') {
    return fail('empty — an empty context means "not set", not a scope');
  }
  // Node encodes a lone surrogate in UTF-8 as U+FFFD: different application values would become one scope.
  if (/\p{Cs}/u.test(text)) {
    return fail('a lone UTF-16 surrogate — U+FFFD would go to the database instead of the character');
  }
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(text)) {
    return fail('a control or invisible character (NUL, a zero-width space, BOM, a filler)');
  }
  if (text !== text.trim()) {
    return fail('a space at the start or at the end');
  }
  if (text !== text.normalize('NFKC')) {
    return fail('the notation is not in NFKC form (composed, fullwidth or compatibility characters)');
  }
  switch (scope.columnType) {
    case SCOPE_COLUMN_TYPE.uuid:
      return SCOPE_ID_FORMAT.uuid.test(text)
        ? text.toLowerCase()
        : fail(`not a uuid (length ${text.length})`);
    case SCOPE_COLUMN_TYPE.bigint:
    case SCOPE_COLUMN_TYPE.integer: {
      const [min, max] = SCOPE_ID_FORMAT.range[scope.columnType];
      if (!SCOPE_ID_FORMAT.integer.test(text) || BigInt(text) < min || BigInt(text) > max) {
        return fail(`not a ${scope.columnType} (length ${text.length})`);
      }
      return String(BigInt(text));
    }
    default:
      return text;
  }
}
