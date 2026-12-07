import { MIGRATION_SCOPE_LIMITS } from '../constants/migration-scope-limits.constant';
import { visibleLength } from '../scope/visible-length';

/**
 * Allowances of the gates (`notScoped`, `adoptedLater`, `dataMigrations`): a reason shorter than the threshold — by
 * visible characters: zero-width spaces and fillers do not add up to the threshold —
 * and an entry that was not needed (`used` is which ones were needed). One text
 * for both gates: the coverage gate merges their reports and removes repeats.
 */
export function allowanceProblems(
  kind: 'notScoped' | 'adoptedLater' | 'dataMigrations',
  entries: Readonly<Record<string, unknown>>,
  used: ReadonlySet<string> | null,
): { readonly reasons: string[]; readonly unused: string[] } {
  const reasons: string[] = [];
  const unused: string[] = [];
  for (const [name, reason] of Object.entries(entries)) {
    if (typeof reason !== 'string' || visibleLength(reason) < MIGRATION_SCOPE_LIMITS.MIN_REASON_LENGTH) {
      reasons.push(
        `allowance ${name}: the reason is shorter than ${MIGRATION_SCOPE_LIMITS.MIN_REASON_LENGTH} characters — explain why`,
      );
    }
    if (used !== null && !used.has(name)) {
      unused.push(`${kind}.${name}: not needed — remove the entry`);
    }
  }
  return { reasons, unused };
}
