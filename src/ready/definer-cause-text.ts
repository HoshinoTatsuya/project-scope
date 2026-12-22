import type { DefinerCause } from '../types/definer-cause.type';

/** Why code with owner rights leads past the scope policies, for the refusal text. */
export function definerCauseText(cause: DefinerCause): string {
  const inner = cause.via === null ? '' : `it reaches ${cause.via}, `;
  const role = `"${cause.role}"`;
  const unread = 'and the body names it or cannot be read (dynamic SQL, another language)';
  switch (cause.kind) {
    case 'bypass':
      return `${inner}it runs as ${role}, which bypasses the scope policies (a superuser, BYPASSRLS, a member of such a role or of the cross-scope access role): the body sees and changes the rows of all scopes`;
    case 'policy':
      return `${inner}it runs as ${role}, which has a permissive policy of its own (${cause.object}), ${unread}: it sees rows that the scope policy hides`;
    case 'relation':
      return `${inner}it runs as ${role}, which may read or change ${cause.object}, a relation over scope data without protection, ${unread}`;
    case 'truncate':
      return `${inner}it runs as ${role}, which may TRUNCATE ${cause.object}, and the body has a TRUNCATE or cannot be read: TRUNCATE does not pass the policies`;
    case 'files':
      return `${inner}it runs as ${role}, which may read or write server files, and the body does or cannot be read: the table files hold the rows of all scopes`;
    case 'cascade':
      return `${inner}it runs as ${role}, which may start the cascade ${cause.object}, and the body changes the first table or cannot be read: the cascade goes past the policies into every scope`;
    case 'unforced':
      return `${inner}it runs as ${role}, the owner of ${cause.object}, ${unread}: inside a foreign key action FORCE ROW LEVEL SECURITY does not apply to the owner, and it sees and changes the rows of all scopes`;
  }
}
