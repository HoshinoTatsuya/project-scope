import type { OwnerRightsFacts } from '../types/owner-rights-facts.type';

/**
 * What to do about a SECURITY DEFINER routine, by the way the session reaches it: a trigger runs it without
 * EXECUTE of the session, so revoking EXECUTE changes nothing there.
 */
export function definerAdvice(facts: Pick<OwnerRightsFacts, 'paths' | 'definer'>): string {
  const inner = facts.definer?.via ?? null;
  const target = inner === null ? '' : ` of it or of ${inner}`;
  const owner = `make a role without such access the owner${target} (ALTER FUNCTION … OWNER TO …)`;
  const ways = {
    execute: 'revoke EXECUTE (from PUBLIC too)',
    trigger: 'drop the trigger',
    'event-trigger': 'drop the event trigger',
  } as const;
  const exits = facts.paths.flatMap((path) => (path in ways ? [ways[path as keyof typeof ways]] : []));
  return exits.length === 0 ? owner : `${owner}, or ${exits.join(' and ')}`;
}
