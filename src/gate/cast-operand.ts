import { SQL_TYPE_SOURCE } from '../constants/sql-type-source.constant';
import { parenthesizedBody } from './parenthesized-body';

/** What is cast in `value::type`, `CAST(value AS type)`, in any nesting and in parentheses; other text is returned as is. */
export function castOperand(expression: string): string {
  const written = new RegExp(` ?:: ?${SQL_TYPE_SOURCE}$`, 'i');
  const named = new RegExp(`^(.+) AS ${SQL_TYPE_SOURCE}$`, 'i');
  let text = expression.trim();
  for (;;) {
    const list = parenthesizedBody(text.replace(/^CAST ?(?=\()/i, ''));
    const inner = list?.rest === '' ? list.body.trim() : null;
    const cast = inner !== null && /^CAST ?\(/i.test(text) ? named.exec(inner)?.[1] : inner;
    const next = cast ?? text.replace(written, '').trim();
    if (next === text) {
      return text;
    }
    text = next;
  }
}
