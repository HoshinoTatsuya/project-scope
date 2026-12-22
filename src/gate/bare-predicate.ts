import { parenthesizedBody } from './parenthesized-body';
import { policyTail } from './policy-tail';

/** A policy condition for comparison (`policyTail`) without the parentheses around the whole of it. */
export function barePredicate(expression: string): string {
  let bare = policyTail(expression);
  for (;;) {
    const inner = parenthesizedBody(bare);
    if (inner === null || inner.rest !== '') {
      return bare;
    }
    bare = inner.body.trim();
  }
}
